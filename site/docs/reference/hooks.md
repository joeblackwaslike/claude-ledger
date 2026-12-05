---
title: Hooks Reference
---

# Hooks Reference

Remove this page if claude-ledger does not have a hooks/plugin system.

## Available Hooks

| Hook | When it fires | Arguments |
|------|--------------|-----------|
| `onInit` | Replace with real hook | `(config: Config) => void` |

## Example

```typescript
import { createInstance } from 'claude-ledger';

const instance = createInstance({
  hooks: {
    onInit: (config) => {
      console.log('Initialized', config);
    },
  },
});
```
