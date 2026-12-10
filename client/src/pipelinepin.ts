// Keeps compiled render pipelines and shader programs for the renderer's lifetime.
//
// three's renderer frees a pipeline (and its programs) as soon as no render object uses it: the last horse sent
// back, the last pickaxe put away, the last effect of a kind faded. The next one of that kind then compiles and links
// its shaders again, synchronously in the frame (getProgramParameter waits for the link: 100-200 ms a program on
// the d3d12 driver), and in a 50 v 50 war the same few kinds come and go every second. The set of shader variants is
// small and fixed (materials x skinning x shadow pass), so keeping them all costs little memory and no frame ever
// compiles a variant it has seen before. The node-builder states (the shader code generated from a material's node
// graph) are freed the same way and kept the same way.

/** the part of three's Pipelines (renderers/common/Pipelines.js, r187) this patches */
export interface PipelineCache {
  _releasePipeline(pipeline: unknown): void;
  _releaseProgram(program: unknown): void;
}

export interface PinStats {
  /** releases kept back (each would have meant a recompile on next use) */
  keptPipelines: number;
  keptPrograms: number;
}

/** makes `pipelines` keep what it would free; returns the counts of what it kept */
export function pinPipelines(pipelines: PipelineCache | null | undefined): PinStats {
  const stats: PinStats = { keptPipelines: 0, keptPrograms: 0 };
  if (!pipelines || typeof pipelines._releasePipeline !== 'function' || typeof pipelines._releaseProgram !== 'function') return stats;
  // the pipeline stays in the cache under its key with usedTimes 0: the next render object of that kind takes it again
  pipelines._releasePipeline = () => {
    stats.keptPipelines++;
  };
  pipelines._releaseProgram = () => {
    stats.keptPrograms++;
  };
  return stats;
}

/** the part of three's NodeManager (renderers/common/nodes/NodeManager.js, r187) this patches */
export interface NodeStateCache {
  nodeBuilderCache: Map<string, unknown>;
}

/**
 * makes the node manager keep each shared node-builder state (the material's shader generated from its node graph)
 * when its last render object goes: the next material of that kind skips the TSL build. Returns the count kept.
 */
export function pinNodeStates(nodes: NodeStateCache | null | undefined): { kept: number } {
  const stats = { kept: 0 };
  const cache = nodes?.nodeBuilderCache;
  if (!(cache instanceof Map)) return stats;
  cache.delete = (key: string) => {
    stats.kept++;
    return cache.has(key);
  };
  return stats;
}

/** the renderer's node manager (a private field once init() has run) */
export function rendererNodes(renderer: unknown): NodeStateCache | null {
  return ((renderer as { _nodes?: NodeStateCache | null })._nodes ?? null) as NodeStateCache | null;
}

/** the renderer's pipeline cache (three keeps it in a private field once init() has run) */
export function rendererPipelines(renderer: unknown): PipelineCache | null {
  return ((renderer as { _pipelines?: PipelineCache | null })._pipelines ?? null) as PipelineCache | null;
}
