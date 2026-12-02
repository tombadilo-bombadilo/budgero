# @budgero/ops

The op-code registry: for every mutation, how it executes, how it is undone and which queries it invalidates. The app's mutation router and headless clients dispatch through the same registry, so an op behaves the same wherever it runs.

The package has no UI dependency (no React, no app aliases) and is consumed as source: its `exports` point at `src/`, and the host's bundler compiles it.

A host provides the runtime the registry reads from with `setRuntime` from `@budgero/ops/runtime`. The app does it in `packages/app/src/shared/runtime/global.ts`; a headless client calls it once its services are ready.
