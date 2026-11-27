/** Browser-safe SSE reader. Keeps UTF-8 and event boundaries across network chunks. */
export async function readInterpretationStream(
  response: Response,
  onText: (text: string) => void,
): Promise<string> {
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.error === 'string' ? body.error : '解读请求失败，请检查 AI 设置。');
  }
  if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    throw new Error('解读服务未返回有效数据流。');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let text = '';
  let complete = false;
  const consume = (event: string) => {
    const data = event.split('\n').filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).replace(/^ /, '')).join('\n');
    if (!data || complete) return;
    if (data === '[DONE]') { complete = true; return; }
    let parsed: { error?: unknown; delta?: { text?: unknown } };
    try { parsed = JSON.parse(data); } catch { throw new Error('解读数据格式错误，请重试。'); }
    if (typeof parsed.error === 'string') throw new Error(parsed.error);
    const delta = parsed.delta?.text;
    if (typeof delta === 'string') {
      text += delta;
      if (text.length > 100_000) throw new Error('解读过长，已停止接收。');
      onText(text);
    }
  };
  try {
    while (!complete) {
      const { value, done } = await reader.read();
      pending += done ? decoder.decode() : decoder.decode(value, { stream: true });
      pending = pending.replace(/\r\n/g, '\n');
      let boundary: number;
      while ((boundary = pending.indexOf('\n\n')) >= 0) {
        consume(pending.slice(0, boundary));
        pending = pending.slice(boundary + 2);
        if (complete) break;
      }
      if (pending.length > 100_000) throw new Error('解读数据异常，已停止接收。');
      if (done) {
        if (pending.trim()) consume(pending);
        break;
      }
    }
    if (!complete) throw new Error('连接中断，解读尚未完成，请重试。');
    if (!text.trim()) throw new Error('模型没有返回解读内容，请检查模型名称后重试。');
    return text;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
