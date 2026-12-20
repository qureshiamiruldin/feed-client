import type { Check } from './types.js';

/** Starting checks for a new Google Shopping feed (Merchant Center product data basics). */
export const DEFAULT_GOOGLE_CHECKS: Check[] = [
  { field: 'id', severity: 'error', message: 'id is empty', fail_when: { field: 'id', op: 'is_empty' } },
  { field: 'id', severity: 'error', message: 'same id on two rows', fail_when: { field: 'id', op: 'is_duplicate' } },
  { field: 'title', severity: 'error', message: 'title is empty', fail_when: { field: 'title', op: 'is_empty' } },
  { field: 'title', severity: 'error', message: 'title over 150 characters', fail_when: { field: 'title', op: 'longer_than', value: 150 } },
  { field: 'description', severity: 'error', message: 'description is empty', fail_when: { field: 'description', op: 'is_empty' } },
  { field: 'description', severity: 'error', message: 'description over 5,000 characters', fail_when: { field: 'description', op: 'longer_than', value: 5000 } },
  { field: 'link', severity: 'error', message: 'link is empty', fail_when: { field: 'link', op: 'is_empty' } },
  { field: 'image_link', severity: 'error', message: 'image_link is empty', fail_when: { field: 'image_link', op: 'is_empty' } },
  { field: 'price', severity: 'error', message: 'price is empty', fail_when: { field: 'price', op: 'is_empty' } },
  {
    field: 'availability', severity: 'error', message: 'availability is not a Google value',
    fail_when: { field: 'availability', op: 'not_in_list', value: ['in stock', 'out of stock', 'preorder', 'backorder'] },
  },
  { field: 'brand', severity: 'warning', message: 'brand is empty', fail_when: { field: 'brand', op: 'is_empty' } },
  {
    field: 'gtin', severity: 'warning', message: 'no gtin or mpn',
    fail_when: { all: [{ field: 'gtin', op: 'is_empty' }, { field: 'mpn', op: 'is_empty' }, { field: 'identifier_exists', op: 'not_equals', value: 'no' }] },
  },
  { field: 'google_product_category', severity: 'warning', message: 'google_product_category is empty', fail_when: { field: 'google_product_category', op: 'is_empty' } },
  { field: 'product_type', severity: 'warning', message: 'product_type is empty', fail_when: { field: 'product_type', op: 'is_empty' } },
];
