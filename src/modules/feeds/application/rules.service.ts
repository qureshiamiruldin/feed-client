import { AppError } from '../../../common/errors.js';
import type { EngineRunner } from '../engine/runner.js';
import type { Lookups, Rule } from '../engine/types.js';
import { normalizeRules, validateRuleSet } from '../engine/validate.js';
import type { FeedsService } from './feeds.service.js';
import { runView } from './feeds.service.js';
import { canEdit, type FeedsRepository, type RuleVersionRecord } from './ports.js';
import type { ImportRowsCache, RunQueue } from './run-queue.js';

const PREVIEW_TIMEOUT_MS = 20_000;

const versionView = (v: RuleVersionRecord) => ({
  version: v.version, note: v.note, publishedAt: v.publishedAt, publishedBy: v.publishedByName,
  ruleCount: v.rules.length, rules: v.rules, lookups: v.lookups,
});

const sameSpec = (a: { rules: unknown; lookups: unknown }, b: { rules: unknown; lookups: unknown }) =>
  JSON.stringify(a.rules) === JSON.stringify(b.rules) && JSON.stringify(a.lookups) === JSON.stringify(b.lookups);

/** "/rules/2/actions/0/target" -> "rule 3, action 1, target" (for messages people read). */
export function humanPath(path: string): string {
  return path
    .split("/")
    .filter(Boolean)
    .reduce<string[]>((out, part, i, all) => {
      const prev = all[i - 1];
      if (/^\d+$/.test(part)) {
        const n = Number(part) + 1;
        if (prev === "rules") out.push(`rule ${n}`);
        else if (prev === "actions") out.push(`action ${n}`);
        else if (prev === "all" || prev === "any") out.push(`condition ${n}`);
        else out.push(String(n));
      } else if (!["rules", "actions", "all", "any"].includes(part)) out.push(prev === "lookups" ? `table ${part}` : part);
      return out;
    }, [])
    .join(", ");
}

/** Draft rules, live preview, publish (numbered versions), history and restore. */
export class RulesService {
  constructor(
    private readonly repo: FeedsRepository,
    private readonly feeds: FeedsService,
    private readonly queue: RunQueue,
    private readonly runner: EngineRunner,
    private readonly rowsCache: ImportRowsCache,
  ) {}

  private check(rules: unknown, lookups: unknown): { rules: Rule[]; lookups: Lookups } {
    const problems = validateRuleSet(rules, lookups);
    if (problems.length) {
      const first = problems[0]!;
      throw AppError.unprocessable(`Some rules are not complete yet: ${humanPath(first.path)} ${first.message}.`, problems);
    }
    return { rules: normalizeRules(rules as Rule[]), lookups: lookups as Lookups };
  }

  async get(feedId: string, userId: string) {
    const { feed, role } = await this.feeds.access(feedId, userId);
    const published = await this.repo.latestVersion(feed.id);
    // A feed that never had a draft saved starts from its published rules.
    const draft = feed.draftUpdatedAt || !published
      ? { rules: feed.draftRules, lookups: feed.draftLookups }
      : { rules: published.rules, lookups: published.lookups };
    return {
      draft: { ...draft, updatedAt: feed.draftUpdatedAt },
      published: published ? versionView(published) : null,
      hasUnpublishedChanges: published ? !sameSpec(draft, published) : draft.rules.length > 0,
      checks: feed.checks,
      canEdit: canEdit(role),
    };
  }

  async saveDraft(feedId: string, userId: string, body: { rules: unknown; lookups: unknown }) {
    const { feed } = await this.feeds.access(feedId, userId, true);
    const spec = this.check(body.rules, body.lookups);
    await this.repo.saveDraft(feed.id, spec.rules, spec.lookups);
    return this.get(feedId, userId);
  }

  async discardDraft(feedId: string, userId: string) {
    const { feed } = await this.feeds.access(feedId, userId, true);
    const published = await this.repo.latestVersion(feed.id);
    await this.repo.saveDraft(feed.id, published?.rules ?? [], published?.lookups ?? {});
    return this.get(feedId, userId);
  }

  async preview(feedId: string, userId: string, body: { rules: unknown; lookups: unknown; focusRuleId?: string; lookupId?: string; onlyChanged?: boolean }) {
    const { feed } = await this.feeds.access(feedId, userId);
    const spec = this.check(body.rules, body.lookups);
    const imp = await this.repo.latestImport(feed.id);
    if (!imp) throw new AppError(409, 'NO_DATA', 'Upload the feed file to preview rules.');
    const rows = await this.rowsCache.get(imp.id, feed.columnMap);
    return this.runner.run(
      {
        kind: 'preview',
        input: {
          rows, rules: spec.rules, lookups: spec.lookups, checks: feed.checks,
          ...(body.focusRuleId ? { focusRuleId: body.focusRuleId } : {}),
          ...(body.lookupId ? { lookupId: body.lookupId } : {}),
          onlyChanged: body.onlyChanged ?? false,
        },
      },
      PREVIEW_TIMEOUT_MS,
    ).catch((error: Error) => {
      throw AppError.unprocessable(error.message);
    });
  }

  /** Rules proposed from the audit, worked out against the rules being edited (saved or not). */
  async suggestions(feedId: string, userId: string, body: { rules: unknown; lookups: unknown }) {
    const { feed } = await this.feeds.access(feedId, userId);
    const spec = this.check(body.rules, body.lookups);
    const imp = await this.repo.latestImport(feed.id);
    if (!imp) throw new AppError(409, 'NO_DATA', 'Upload the feed file to get suggestions.');
    const rows = await this.rowsCache.get(imp.id, feed.columnMap);
    return this.runner
      .run({ kind: 'suggest', input: { rows, rules: spec.rules, lookups: spec.lookups, checks: feed.checks } }, PREVIEW_TIMEOUT_MS)
      .catch((error: Error) => {
        throw AppError.unprocessable(error.message);
      });
  }

  async publish(feedId: string, userId: string, note: string | undefined) {
    const { feed } = await this.feeds.access(feedId, userId, true);
    const current = await this.get(feedId, userId);
    const spec = this.check(current.draft.rules, current.draft.lookups);
    if (current.published && !current.hasUnpublishedChanges) throw new AppError(409, 'NOTHING_TO_PUBLISH', 'There are no changes to publish.');
    const version = await this.repo.publishVersion(feed.id, spec.rules, spec.lookups, note?.trim() || null, userId);
    await this.repo.saveDraft(feed.id, spec.rules, spec.lookups);
    const run = await this.queue.enqueue(feed.id, 'publish', userId);
    return { version: versionView(version), run: run ? runView(run) : null };
  }

  async versions(feedId: string, userId: string) {
    const { feed } = await this.feeds.access(feedId, userId);
    return (await this.repo.listVersions(feed.id)).map(versionView);
  }

  /** Copies an old version into the draft. It goes live only when published. */
  async restore(feedId: string, userId: string, version: number) {
    const { feed } = await this.feeds.access(feedId, userId, true);
    const v = await this.repo.getVersion(feed.id, version);
    if (!v) throw AppError.notFound('Version');
    await this.repo.saveDraft(feed.id, v.rules, v.lookups);
    return this.get(feedId, userId);
  }
}
