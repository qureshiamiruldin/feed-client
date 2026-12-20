import type { Row } from './types.js';

/** Google Merchant Center product attributes we pass through (others, e.g. click stats, are left out). */
const GOOGLE_FIELDS = [
  'id', 'title', 'description', 'link', 'image_link', 'additional_image_link', 'mobile_link', 'canonical_link',
  'availability', 'availability_date', 'expiration_date', 'price', 'sale_price', 'sale_price_effective_date',
  'unit_pricing_measure', 'unit_pricing_base_measure', 'cost_of_goods_sold', 'google_product_category', 'product_type',
  'brand', 'gtin', 'mpn', 'identifier_exists', 'condition', 'adult', 'multipack', 'is_bundle', 'energy_efficiency_class',
  'age_group', 'color', 'gender', 'material', 'pattern', 'size', 'size_type', 'size_system', 'item_group_id',
  'product_length', 'product_width', 'product_height', 'product_weight', 'product_highlight', 'ads_redirect',
  'custom_label_0', 'custom_label_1', 'custom_label_2', 'custom_label_3', 'custom_label_4', 'promotion_id',
  'excluded_destination', 'included_destination', 'shopping_ads_excluded_country', 'pause', 'shipping_label',
  'shipping_weight', 'shipping_length', 'shipping_width', 'shipping_height', 'ships_from_country', 'transit_time_label',
  'max_handling_time', 'min_handling_time', 'tax_category', 'feed_label', 'lifestyle_image_link',
] as const;

/** Fields that may hold several comma-separated values; each becomes its own element. */
const MULTI = new Set(['additional_image_link', 'product_highlight', 'excluded_destination', 'included_destination', 'lifestyle_image_link']);
const MULTI_MAX: Record<string, number> = { additional_image_link: 10, lifestyle_image_link: 10, product_highlight: 10 };

const INVALID_XML = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
export const xmlEscape = (s: string) =>
  s.replace(INVALID_XML, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

const el = (name: string, value: string) => `<g:${name}>${xmlEscape(value)}</g:${name}>`;

/** RSS 2.0 product feed in Google's g: namespace. */
export function toGoogleXml(rows: readonly Row[], meta: { title: string; link: string; description: string }): string {
  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">',
    '<channel>',
    `<title>${xmlEscape(meta.title)}</title>`,
    `<link>${xmlEscape(meta.link)}</link>`,
    `<description>${xmlEscape(meta.description)}</description>`,
  ];
  for (const row of rows) {
    const parts: string[] = [];
    for (const f of GOOGLE_FIELDS) {
      const raw = row[f];
      const value = typeof raw === 'string' ? raw.trim() : raw === undefined || raw === null ? '' : String(raw);
      if (!value) continue;
      if (MULTI.has(f)) {
        const items = value.split(',').map((s) => s.trim()).filter(Boolean).slice(0, MULTI_MAX[f] ?? 50);
        for (const item of items) parts.push(el(f, item));
      } else parts.push(el(f, value));
    }
    const country = typeof row['shipping_country'] === 'string' ? row['shipping_country'].trim() : '';
    if (country) parts.push(`<g:shipping>${el('country', country)}</g:shipping>`);
    out.push(`<item>${parts.join('')}</item>`);
  }
  out.push('</channel>', '</rss>', '');
  return out.join('\n');
}
