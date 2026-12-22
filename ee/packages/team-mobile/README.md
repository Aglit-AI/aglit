# @aglit-ai/ee-team-mobile

Opening and answering a **team invitation** in the phone app. The core side is
[`packages/mobile-app/edition`](../../../packages/mobile-app/edition/index.ts);
Metro includes `register.ts` when this folder exists. Without it, the app
ignores invitation links.

Licensed under the [Aglit Enterprise License](../../LICENSE).

Check it with `pnpm --dir ee/packages/team-mobile run type-check`.
