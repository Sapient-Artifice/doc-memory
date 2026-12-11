import type { EmbeddingProvider } from './interface.js';

export interface TransformersConfig {
  /** Model ID from Hugging Face. Default: 'Xenova/all-MiniLM-L6-v2' */
  model?: string;
  /** Embedding dimension. Inferred from model if not set. */
  dimension?: number;
  /** Max characters to process per text (truncated). Default: 2000 */
  maxChars?: number;
  /**
   * When false, the model must already be in the local cache: a runtime
   * download from the Hub is remote egress by another name, so a device-
   * or lan-locality instance sets this and fails loudly on a cold cache
   * instead of silently fetching. Default (undefined) keeps the library's
   * behaviour.
   */
  allowRemoteModels?: boolean;
}

// Known model dimensions
const MODEL_DIMENSIONS: Record<string, number> = {
  'Xenova/all-MiniLM-L6-v2': 384,
  'Xenova/bge-small-en-v1.5': 384,
  'Xenova/nomic-embed-text-v1.5': 768,
  'nomic-ai/nomic-embed-text-v1.5': 768,
};

export class TransformersJsEmbeddings implements EmbeddingProvider {
  private modelId: string;
  private maxChars: number;
  private allowRemoteModels?: boolean;
  private pipeline: any | null = null;
  readonly dimension: number;

  constructor(config: TransformersConfig = {}) {
    this.modelId = config.model || 'Xenova/all-MiniLM-L6-v2';
    const knownDim = MODEL_DIMENSIONS[this.modelId];
    if (!config.dimension && !knownDim && this.modelId !== 'Xenova/all-MiniLM-L6-v2') {
      console.error(`[doc-memory] Unknown model "${this.modelId}" — defaulting to 384 dimensions. Set DOC_MEMORY_EMBEDDINGS dimension explicitly if this model produces a different size.`);
    }
    this.dimension = config.dimension || knownDim || 384;
    this.maxChars = config.maxChars || 2000;
    this.allowRemoteModels = config.allowRemoteModels;
  }

  private async getPipeline() {
    if (!this.pipeline) {
      const { pipeline, env } = await import('@huggingface/transformers');
      if (this.allowRemoteModels === false) {
        env.allowRemoteModels = false;
      }
      this.pipeline = await pipeline('feature-extraction', this.modelId);
    }
    return this.pipeline;
  }

  async generate(text: string): Promise<number[]> {
    const [embedding] = await this.generateBatch([text]);
    return embedding;
  }

  async generateBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];

    const pipe = await this.getPipeline();
    const results: number[][] = [];

    for (const text of texts) {
      const truncated = text.slice(0, this.maxChars);
      const output = await pipe(truncated, { pooling: 'mean', normalize: true });
      // output is a Tensor — extract the array
      const embedding = Array.from(output.data as Float32Array).slice(0, this.dimension);
      results.push(embedding);
    }

    return results;
  }
}
