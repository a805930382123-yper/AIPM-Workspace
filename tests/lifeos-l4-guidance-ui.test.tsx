import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
const w = dom.window;
for (const [name, value] of Object.entries({
  window: w,
  document: w.document,
  navigator: w.navigator,
  HTMLElement: w.HTMLElement,
  HTMLInputElement: w.HTMLInputElement,
  HTMLTextAreaElement: w.HTMLTextAreaElement,
  HTMLSelectElement: w.HTMLSelectElement,
  Event: w.Event,
  Node: w.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { PromptAiWorkbench } = await import('../app/pages/PromptAiWorkbench.tsx');
const { TEMPLATES } = await import('../services/prompt-ai/service.ts');
const tick = () => new Promise((r) => setTimeout(r, 0));
const button = (text: string) =>
  [...w.document.querySelectorAll('button')].find((x) => x.textContent?.trim() === text)!;
const setValue = async (element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!;
    setter.call(element, value);
    element.dispatchEvent(new w.Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    await tick();
  });
};
test('四场景映射、七选项、手动默认与切换保持字段/勾选', async () => {
  const old = globalThis.fetch;
  let posts = 0;
  globalThis.fetch = async (input, init) => {
    if (init?.method === 'POST') posts++;
    const url = String(input);
    return new Response(
      JSON.stringify(
        url.includes('schema')
          ? { templates: TEMPLATES }
          : url === '/api/wiki?summary=true'
            ? { items: [{ id: 'w', title: '虚构页面', type: 'concept', knowledge_status: 'unreviewed' }] }
            : { items: [] },
      ),
    );
  };
  const root = createRoot(w.document.getElementById('root')!);
  try {
    await act(async () => {
      root.render(
        createElement(PromptAiWorkbench, { mode: 'generator', onLibrary: () => {}, onSaved: () => {}, categories: [] }),
      );
      await tick();
    });
    const select = w.document.querySelector('select[aria-label="场景模板"]') as HTMLSelectElement;
    assert.equal(select.options.length, 7);
    for (const [id, title, keyword] of [
      ['customer_interview', '经销商访谈准备', '未访谈'],
      ['business_process', '门店补货流程梳理', '负责人'],
      ['requirements', '业务问题转 AI 需求访谈', '收益'],
      ['industry_learning', '材料阅读与问题整理', '引用'],
    ]) {
      await setValue(select, id);
      assert.match(w.document.body.textContent!, new RegExp(title));
      assert.match(w.document.body.textContent!, new RegExp(keyword));
    }
    for (const id of ['custom', 'ai_solution', 'meeting_notes']) {
      await setValue(select, id);
      assert.equal(w.document.querySelector('.scenario-guidance'), null);
    }
    await setValue(select, 'customer_interview');
    const task = w.document.querySelector('textarea')!;
    await setValue(task, '虚构任务');
    await act(async () => {
      button('手动填写 Brief').click();
      await tick();
    });
    const role = w.document.querySelector('textarea[aria-label="角色"]') as HTMLTextAreaElement;
    const goal = w.document.querySelector('textarea[aria-label="目标"]') as HTMLTextAreaElement;
    assert.equal(role.value, '待用户补充');
    assert.equal(goal.value, '虚构任务');
    await setValue(goal, '用户明确目标');
    const checkbox = w.document.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await act(async () => {
      checkbox.click();
    });
    const next = w.document.querySelector('select[aria-label="场景模板"]') as HTMLSelectElement;
    await setValue(next, 'requirements');
    assert.equal(goal.value, '用户明确目标');
    assert.equal(checkbox.checked, true);
    assert.match(w.document.body.textContent!, /业务问题转 AI 需求访谈/);
    assert.equal(posts, 0);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = old;
  }
});

test('迟到 Brief 被切换取消，手动 Brief 请求不含帮助文案', async () => {
  const old = globalThis.fetch;
  let release!: (r: Response) => void;
  let payload: any;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === '/api/prompt-ai/brief')
      return await new Promise<Response>((r) => {
        release = r;
      });
    if (url === '/api/prompt-ai/generate') {
      payload = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          draftId: 'd',
          preview: {
            name: '预览',
            category: 'customer',
            scenario: '情景',
            body: '正文',
            inputRequirements: '输入',
            outputRequirements: '输出',
            relatedWikiIds: [],
            examples: '',
            tags: [],
            favorite: false,
          },
          relatedWiki: [],
          contextBudget: { used: 0, maxTotal: 12000 },
        }),
      );
    }
    return new Response(JSON.stringify(url.includes('schema') ? { templates: TEMPLATES } : { items: [] }));
  };
  const root = createRoot(w.document.getElementById('root')!);
  try {
    await act(async () => {
      root.render(
        createElement(PromptAiWorkbench, { mode: 'generator', onLibrary: () => {}, onSaved: () => {}, categories: [] }),
      );
      await tick();
    });
    await setValue(w.document.querySelector('textarea')!, '原始任务');
    await act(async () => {
      button('生成 Brief').click();
      await tick();
    });
    await setValue(w.document.querySelector('select[aria-label="场景模板"]') as HTMLSelectElement, 'requirements');
    await act(async () => {
      release(
        new Response(
          JSON.stringify({
            draftId: 'late',
            brief: {
              taskName: '迟到',
              taskType: 'x',
              role: 'x',
              goal: 'x',
              context: 'x',
              input: 'x',
              tasks: 'x',
              constraints: 'x',
              output: 'x',
            },
            wikiCandidates: [],
          }),
        ),
      );
      await tick();
    });
    assert.ok(button('手动填写 Brief'));
    assert.doesNotMatch(w.document.body.textContent!, /迟到/);
    await act(async () => {
      button('手动填写 Brief').click();
      await tick();
    });
    await setValue(w.document.querySelector('textarea[aria-label="目标"]') as HTMLTextAreaElement, '明确目标');
    await act(async () => {
      button('生成 Prompt').click();
      await tick();
    });
    assert.deepEqual(payload, {
      brief: {
        taskName: '原始任务',
        taskType: '需求分析',
        role: '待用户补充',
        goal: '明确目标',
        context: '待用户补充',
        input: '待用户提供',
        tasks: '待用户补充',
        constraints: '区分事实与推断，不得编造',
        output: '待用户补充',
      },
      relatedWikiIds: [],
    });
    assert.doesNotMatch(JSON.stringify(payload), /填写建议|经销商访谈准备|业务问题转 AI 需求访谈/);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = old;
  }
});
