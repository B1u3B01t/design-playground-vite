# variants/

Agent-generated swappable-section variants, organized as one directory per
variant run plus a `slots.json` manifest maintained by the server
(`server/slots.ts`). Variants are picked up by the plugin's virtual module
(`plugin/variants.ts`) and swapped into host pages during preview via
`__pg_variant_<slot>` query params.

This directory ships empty: variants are generated per host.
