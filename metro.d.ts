/** Swaps in React's profiling renderer when SEISMO_PROFILE=1, or when `enabled` is true. */
export function withSeismoProfiling<Config extends object>(config: Config, options?: {enabled?: boolean}): Config;
