export async function askConsultant(payload, { signal, fetchImpl = fetch } = {}) {
  let response;
  try {
    response = await fetchImpl('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw error;
    throw new Error('상담 서버에 연결할 수 없습니다. 모델 서버가 실행 중인지 확인해 주세요.');
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('상담 서버가 올바른 응답을 보내지 않았습니다.');
  }
  if (!response.ok) {
    throw new Error(result?.error || '상담 요청에 실패했습니다. 잠시 후 다시 시도해 주세요.');
  }
  if (typeof result?.reply !== 'string' || !result.reply.trim()) {
    throw new Error('상담 답변이 비어 있습니다. 다시 시도해 주세요.');
  }
  return result.reply.trim();
}
