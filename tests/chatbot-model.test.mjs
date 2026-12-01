import test from 'node:test';
import assert from 'node:assert/strict';
import { askConsultant } from '../chatbot-model.mjs';

const request = {
  context: { location: '범계역 일대', industryCode: 'korean-soup', industryName: '한식 · 국밥·탕', radius: 500 },
  analysis: { mock: false, annual_sales: 120000000, competitor_count: 7, foot_traffic: 1200 },
  report: { mock: false, sections: [{ title: '비교', text: '참고 데이터' }] },
  messages: [{ role: 'user', text: '저녁 포장 중심으로 운영하고 싶어요.' }],
};

test('상담 요청은 보고서 맥락을 로컬 API에 보내고 답변을 반환한다', async () => {
  let submitted;
  const reply = await askConsultant(request, {
    fetchImpl: async (url, options) => {
      submitted = { url, options };
      return { ok: true, json: async () => ({ reply: '입지 자료를 참고한 조언입니다.' }) };
    },
  });
  assert.equal(submitted.url, '/api/chat');
  assert.equal(submitted.options.method, 'POST');
  assert.equal(JSON.parse(submitted.options.body).report.sections[0].text, '참고 데이터');
  assert.equal(reply, '입지 자료를 참고한 조언입니다.');
});

test('상담 API의 오류 메시지를 사용자에게 전달한다', async () => {
  await assert.rejects(askConsultant(request, {
    fetchImpl: async () => ({
      ok: false,
      json: async () => ({ error: 'Gemini API 키가 설정되지 않았습니다.' }),
    }),
  }), /Gemini API 키가 설정되지 않았습니다/);
});

test('잘못된 상담 응답은 오류로 처리한다', async () => {
  await assert.rejects(askConsultant(request, {
    fetchImpl: async () => ({ ok: true, json: async () => ({ reply: '' }) }),
  }), /상담 답변이 비어 있습니다/);
});
