/// <reference types="node" />

import "vitest";

declare module "vitest" {
  interface ProvidedContext {
    benchmarkBaseUrl: string;
  }
}
