// Type surface for the plugin-served virtual variant module. See plugin/variants.ts.
declare module 'virtual:playground/variants' {
  /** { slot: [variantId, ...] } derived from playground/variants/<slot>/<id>.tsx. */
  export function listVariantSlots(): Record<string, string[]>;
  /** The component for a slot, from the current realm's `?__pg_variant_<slot>`, else `real`. */
  export function resolvePreviewVariant<T>(slot: string, real: T): T;
}
