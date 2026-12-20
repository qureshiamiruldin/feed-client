import type { Static, TSchema } from 'typebox';
import { Compile } from 'typebox/compile';
import { AppError, type ErrorDetail } from './errors.js';

const MAX_DETAILS = 20;

/** Compiles a TypeBox schema once; `parse` applies defaults, optional coercion, then checks. */
export function validator<T extends TSchema>(schema: T, opts: { coerce?: boolean } = {}) {
  const v = Compile(schema);
  return {
    parse(value: unknown): Static<T> {
      let candidate = v.Default(value);
      if (opts.coerce) candidate = v.Convert(candidate);
      if (v.Check(candidate)) return candidate as Static<T>;
      const details: ErrorDetail[] = [];
      for (const e of v.Errors(candidate)) {
        details.push({ path: e.instancePath || '/', message: e.message });
        if (details.length >= MAX_DETAILS) break;
      }
      throw AppError.badRequest('Validation failed', details);
    },
  };
}
