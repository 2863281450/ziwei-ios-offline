import { ApiError } from './security';
import { DEFAULT_MAX_TOKENS, isValidMaxTokens } from '../ai-limits';

/** Apply the user-selected generation ceiling; modern models reject legacy max_tokens.
 * https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
 */
export function chatParameters(model: string, baseUrl: string, maxTokens = DEFAULT_MAX_TOKENS): Record<string, number | string> {
  if (!isValidMaxTokens(maxTokens)) throw new ApiError(400, '生成上限必须是 256–16384 之间的整数。');
  const id = model.split('/').at(-1)!.toLowerCase();
  const generation = Number(id.match(/^gpt-(\d+)(?:[.-]|$)/)?.[1] || 0);
  const modern = generation >= 5 || /^o[1-9]\d*(?:[.-]|$)/.test(id);
  const params: Record<string, number | string> = modern ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens };
  // GPT-6 supports low reasoning; never use unsupported "none" or change the selected cap.
  if (generation === 6 && new URL(baseUrl).origin === 'https://api.openai.com') params.reasoning_effort = 'low';
  return params;
}

interface ErrorMetadata { code?: unknown; param?: unknown }
function errorText(status: number, metadata: ErrorMetadata): string {
  const suffix = `（HTTP ${status}）`;
  if (status === 401 || status === 403) return `AI 服务认证失败，请检查 API Key、项目权限或组织验证。${suffix}`;
  if (metadata.code === 'insufficient_quota' || metadata.code === 'billing_hard_limit_reached') return `AI 账户额度不足，请检查 API 余额及账单上限。${suffix}`;
  if (status === 429) return `AI 服务限流，请稍后重试，并检查账户额度。${suffix}`;
  if (metadata.code === 'model_not_found') return `当前账户无权使用该模型，或模型已不可用，请在 AI 设置重新检测并选择模型。${suffix}`;
  if (status === 404 || status === 405) return `该地址未找到聊天接口或所选模型，请检查 Base URL 与模型权限。${suffix}`;
  if (status === 400 && metadata.code === 'unsupported_parameter') {
    if (metadata.param === 'max_tokens') return `模型不支持旧参数 max_tokens，请刷新页面并确认本机服务已更新。${suffix}`;
    if (metadata.param === 'max_completion_tokens') return `该模型服务不支持新版 max_completion_tokens 参数，请选择兼容的模型或服务。${suffix}`;
    if (metadata.param === 'reasoning_effort') return `该服务不支持推理强度参数，请使用兼容的模型或服务。${suffix}`;
    return `模型不支持当前请求参数，请检查服务的聊天接口兼容性。${suffix}`;
  }
  if (status === 400) return `AI 服务拒绝请求参数，请核对模型与聊天接口兼容性。${suffix}`;
  if (status >= 500) return `AI 上游服务暂时不可用，请稍后重试。${suffix}`;
  return `AI 服务请求失败，请检查配置或稍后重试。${suffix}`;
}

/** Classify a bounded JSON error without ever echoing provider messages, URLs or credentials. */
export async function upstreamFailure(response: Response, signal: AbortSignal): Promise<ApiError> {
  let metadata: ErrorMetadata = {};
  const body = response.body;
  if (body && /\bjson\b/i.test(response.headers.get('content-type') || '')) {
    const reader = body.getReader();
    const cancel = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    try {
      const parts: Uint8Array[] = [];
      let size = 0;
      let tooLarge = false;
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 64 * 1024) { tooLarge = true; break; }
        parts.push(value);
      }
      if (!tooLarge && !signal.aborted) {
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const part of parts) { bytes.set(part, offset); offset += part.length; }
        const decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        if (decoded?.error && typeof decoded.error === 'object') metadata = { code: decoded.error.code, param: decoded.error.param };
      }
    } catch { /* Only static status-based text is used for invalid, truncated or non-JSON errors. */ }
    finally {
      signal.removeEventListener('abort', cancel);
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  } else { await body?.cancel().catch(() => {}); }
  return new ApiError(502, errorText(response.status, metadata));
}
