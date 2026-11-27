/** Browser-only helpers. Credentials are never put in a URL or browser storage. */
export function canDiscoverModels(baseUrl: string, apiKey: string, configured: boolean, savedBaseUrl: string): boolean {
  try {
    const url = new URL(baseUrl.trim());
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (baseUrl.trim().length > 2048 || url.username || url.password || url.search || url.hash
      || (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))) return false;
    const key = apiKey.trim();
    if (key) return key.length <= 4096 && /^[\x21-\x7e]+$/.test(key);
    return configured && url.origin === new URL(savedBaseUrl).origin;
  } catch { return false; }
}

export function chooseDetectedModel(current: string, models: string[]): string {
  if (models.includes(current)) return current;
  // Do not guess GPT versions or silently choose the first of several models.
  return models.length === 1 ? models[0] : '';
}
export function filterModels(models: string[], search: string): string[] {
  const query = search.trim().toLowerCase();
  return models.filter(id => id.toLowerCase().includes(query));
}

export async function fetchAvailableModels(baseUrl: string, apiKey: string, signal: AbortSignal): Promise<string[]> {
  const response = await fetch('/api/ai-models', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ baseUrl: baseUrl.trim(), ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : '模型检测失败，可重试或手动填写。');
  if (!Array.isArray(data?.models) || !data.models.length || data.models.length > 2000
    || data.models.some((id: unknown) => typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,127}$/.test(id))) {
    throw new Error('模型列表格式异常，可手动填写模型名称。');
  }
  return data.models;
}

/** A cancelled request must not overwrite a newer address/key, even if fetch ignores abort. */
export function createModelDiscovery(fetcher = fetchAvailableModels) {
  let generation = 0;
  let active: AbortController | null = null;
  const cancel = () => { generation++; active?.abort(); active = null; };
  return {
    cancel,
    async run(baseUrl: string, apiKey: string, onModels: (models: string[]) => void, onError: (error: string) => void) {
      cancel();
      const current = generation;
      const controller = new AbortController();
      active = controller;
      try {
        const models = await fetcher(baseUrl, apiKey, controller.signal);
        if (generation === current && !controller.signal.aborted) onModels(models);
      } catch (error) {
        if (generation === current && !controller.signal.aborted) {
          onError(error instanceof Error ? error.message : '模型检测失败，可手动填写。');
        }
      } finally { if (generation === current) active = null; }
    },
  };
}
