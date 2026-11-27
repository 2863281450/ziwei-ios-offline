import { isValidMaxTokens } from '../source/lib/ai-limits';

export const MAX_PROVIDER_EVENT_BYTES = 64 * 1024;
export const MAX_PROVIDER_BUFFER_BYTES = 128 * 1024;
export const MAX_PROVIDER_OUTPUT_CHARS = 256000;
export class ProviderSSEError extends Error { }

/** Byte-oriented, fatal UTF-8 SSE decoder. Only visible content is exposed; no provider error text. */
export class ProviderSSEParser {
  private readonly line = new Uint8Array(MAX_PROVIDER_BUFFER_BYTES);
  private readonly decoder = new TextDecoder('utf-8', { fatal: true });
  private readonly encoder = new TextEncoder();
  private used = 0;
  private afterCR = false;
  private data: string[] = [];
  private eventBytes = 0;
  private outputChars = 0;
  private visible = false;
  private failed = false;
  private finished = false;
  private sawDone = false;
  constructor(private readonly options: { maxTokens: number; onText(text: string): void }) {
    if (!isValidMaxTokens(options.maxTokens)) throw new ProviderSSEError('生成上限必须是 256–16384 之间的整数。');
  }
  get done() { return this.sawDone; }
  push(bytes: Uint8Array): void {
    if (this.failed) throw new ProviderSSEError('AI 流式解读已中断，请手动重试。');
    if (this.finished || this.sawDone) return;
    try {
      for (const byte of bytes) {
        if (this.sawDone) break;
        if (byte === 13) { this.processLine(); this.afterCR = true; }
        else if (byte === 10) { if (!this.afterCR) this.processLine(); this.afterCR = false; }
        else {
          this.afterCR = false;
          if (this.used >= MAX_PROVIDER_BUFFER_BYTES) throw new ProviderSSEError('AI 响应缓冲过大，已安全停止。');
          this.line[this.used++] = byte;
        }
      }
    } catch (error) { this.failed = true; throw error instanceof ProviderSSEError ? error : new ProviderSSEError('AI 流式响应格式无效，请检查接口兼容性。'); }
  }
  /** Validate a genuine completed answer. This never emits [DONE]; the bridge owns that final marker. */
  finish(): void {
    if (this.failed) throw new ProviderSSEError('AI 流式解读已中断，请手动重试。');
    if (this.finished) return;
    try {
      if (!this.sawDone && this.used) this.processLine();
      if (!this.sawDone && this.data.length) this.processEvent();
      if (!this.sawDone) throw new ProviderSSEError('AI 连接中断，未收到完整结束标记；未完成内容不会用于后续对话。');
      if (!this.visible) throw new ProviderSSEError('模型没有返回可见解读内容，请调整问题或模型后手动重试。');
      this.finished = true;
    } catch (error) { this.failed = true; throw error instanceof ProviderSSEError ? error : new ProviderSSEError('AI 流式响应格式无效，请检查接口兼容性。'); }
  }
  private processLine() {
    let line: string;
    try { line = this.decoder.decode(this.line.subarray(0, this.used)); }
    catch { throw new ProviderSSEError('AI 响应包含无效 UTF-8，已安全停止。'); }
    this.used = 0;
    if (!line) { if (this.data.length) this.processEvent(); return; }
    if (!line.startsWith('data:')) return;
    const value = line.slice(5).replace(/^ /, '');
    this.eventBytes += this.encoder.encode(value).byteLength + (this.data.length ? 1 : 0);
    if (this.eventBytes > MAX_PROVIDER_EVENT_BYTES) throw new ProviderSSEError('AI 响应事件过大，已安全停止。');
    this.data.push(value);
  }
  private processEvent() {
    const source = this.data.join('\n'); this.data = []; this.eventBytes = 0;
    if (source === '[DONE]') { this.sawDone = true; return; }
    let chunk: unknown;
    try { chunk = JSON.parse(source); } catch { throw new ProviderSSEError('AI 流式响应不是有效 JSON，请检查接口兼容性。'); }
    if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) throw new ProviderSSEError('AI 流式响应格式无效。');
    const object = chunk as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(object, 'error')) throw new ProviderSSEError('AI 服务流式响应异常，请检查模型和服务状态。');
    if (object.choices === undefined || object.choices === null) return;
    if (!Array.isArray(object.choices)) throw new ProviderSSEError('AI 流式响应格式无效。');
    if (!object.choices.length) return;
    const first = object.choices[0];
    if (!first || typeof first !== 'object' || Array.isArray(first)) throw new ProviderSSEError('AI 流式响应格式无效。');
    const choice = first as Record<string, unknown>;
    let delta: Record<string, unknown> = {};
    if (choice.delta !== undefined && choice.delta !== null) {
      if (typeof choice.delta !== 'object' || Array.isArray(choice.delta)) throw new ProviderSSEError('AI 流式响应格式无效。');
      delta = choice.delta as Record<string, unknown>;
    }
    // OpenAI content plus compatible delta.text/choice.text. Hidden reasoning/tool fields are ignored.
    const content = delta.content ?? delta.text ?? choice.text;
    if (content !== undefined && content !== null) {
      if (typeof content !== 'string') throw new ProviderSSEError('AI 流式文本格式不兼容。');
      this.outputChars += content.length;
      if (this.outputChars > MAX_PROVIDER_OUTPUT_CHARS) throw new ProviderSSEError('AI 解读输出过长，已安全停止。');
      if (content.trim()) this.visible = true;
      if (content) this.options.onText(content);
    }
    if (choice.finish_reason === 'length') throw new ProviderSSEError(`已达到本次 ${this.options.maxTokens} token 上限；可在 AI 设置调整生成上限，或缩小提问范围。不会自动续写。`);
    if (choice.finish_reason === 'content_filter') throw new ProviderSSEError('AI 服务安全策略终止了解读，请调整问题后手动重试。');
  }
}
