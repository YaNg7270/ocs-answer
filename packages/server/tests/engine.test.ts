import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OCS_HANDLER,
  evaluateOcsHandler,
  generateOcsConfig,
  isAnswererWrappersSupportImageOptimize,
  ocsConfigGenerateSchema,
  validateOcsConfigJson
} from '@ocs-answer/shared';
import { canonicalizeAnswerKey, tallyConsensusVotes } from '../src/engine/consensus.js';
import { formatProviderAnswer } from '../src/engine/formatter.js';
import { buildPrompts, DEFAULT_PROMPTS } from '../src/engine/prompts.js';
import { ConcurrencyLimiter } from '../src/engine/resilience.js';
import {
  cleanQuestionText,
  normalizeQuestion,
  normalizeQuestionType,
  parseOptions,
  sanitizeInput
} from '../src/engine/sanitizer.js';
import { computeQuestionSimilarity } from '../src/engine/similarity.js';
import { getByPath } from '../src/providers/http-bank.js';
import {
  buildSearchQuery,
  parseBingHtml,
  parseDuckDuckGoHtml,
  WebSearchService
} from '../src/search/web-search.js';
import { maskSecret, SecretVault, timingSafeTokenEquals } from '../src/security/crypto.js';

describe('Sanitizer & Normalization', () => {
  it('strips HTML tags, entities, leading question numbers, and full-width chars', () => {
    const raw = '【单选题】12. <p>以下哪项是&nbsp;HTTP&nbsp;协议的默认端口？</p>';
    expect(cleanQuestionText(raw)).toBe('【单选题】12. 以下哪项是 HTTP 协议的默认端口？');
    expect(normalizeQuestion(raw)).toBe('以下哪项是http协议的默认端口');
  });

  it('handles OCS 4.x literal "undefined" and "null" placeholders safely', () => {
    const res = sanitizeInput({
      title: '中国的首都是哪里？',
      type: 'undefined',
      options: 'undefined'
    });
    expect(res.cleanQuestion).toBe('中国的首都是哪里？');
    expect(res.questionType).toBe('unknown');
    expect(res.options).toEqual([]);
  });

  it('parses newline, ###, JSON array, and inline A/B/C/D options', () => {
    const fromNewline = parseOptions('A. 北京\nB. 上海\nC. 广州\nD. 深圳');
    expect(fromNewline.map((o) => `${o.label}:${o.text}`)).toEqual([
      'A:北京',
      'B:上海',
      'C:广州',
      'D:深圳'
    ]);

    const fromInline = parseOptions('A. TCP B. UDP C. HTTP D. FTP');
    expect(fromInline.map((o) => o.text)).toEqual(['TCP', 'UDP', 'HTTP', 'FTP']);

    const fromHash = parseOptions('正确###错误');
    expect(fromHash.map((o) => o.text)).toEqual(['正确', '错误']);
    expect(normalizeQuestionType(undefined, fromHash)).toBe('judgement');
  });

  it('preserves unprefixed options starting with single letter + space while stripping explicit prefixes', () => {
    const unprefixed = parseOptions([
      'A network protocol',
      'B tree',
      'C language',
      'D flip-flop',
      'a dog'
    ]);
    expect(unprefixed.map((o) => o.text)).toEqual([
      'A network protocol',
      'B tree',
      'C language',
      'D flip-flop',
      'a dog'
    ]);

    const explicit = parseOptions(['(A) 北京', '选项B：上海', 'C、广州', 'D  深圳']);
    expect(explicit.map((o) => `${o.label}:${o.text}`)).toEqual([
      'A:北京',
      'B:上海',
      'C:广州',
      'D:深圳'
    ]);
  });

  it('merges split-line OCS option labels like A.\\n对\\nB.\\n错 into clean paired options without breaking bare-letter or unprefixed options', () => {
    const splitJudgement = parseOptions('A.\n对\nB.\n错');
    expect(splitJudgement.map((o) => `${o.label}:${o.text}`)).toEqual(['A:对', 'B:错']);
    expect(normalizeQuestionType(undefined, splitJudgement)).toBe('judgement');

    const splitMultiLine = parseOptions('(A)\n第一行说明\n第二行补充\n(B)\n另一选项');
    expect(splitMultiLine.map((o) => `${o.label}:${o.text}`)).toEqual([
      'A:第一行说明 第二行补充',
      'B:另一选项'
    ]);

    const alternatingBare = parseOptions(['A', '对', 'B', '错']);
    expect(alternatingBare.map((o) => `${o.label}:${o.text}`)).toEqual(['A:对', 'B:错']);

    const allBareLetters = parseOptions(['A', 'B', 'C', 'D']);
    expect(allBareLetters.map((o) => `${o.label}:${o.text}`)).toEqual([
      'A:A',
      'B:B',
      'C:C',
      'D:D'
    ]);
  });

  it('places reasoning before answers in CoT prompts and injects web search context block', () => {
    const { systemPrompt, userPrompt } = buildPrompts({
      cleanQuestion: '普通蒸馏选择烧瓶规格时，加入的液体体积应不超过烧瓶容积的4/5。',
      questionType: 'judgement',
      options: parseOptions('A.\n对\nB.\n错'),
      customPrompts: DEFAULT_PROMPTS,
      searchResults: [
        {
          title: '普通蒸馏实验操作规范',
          url: 'https://example.edu.cn/distill',
          snippet: '蒸馏烧瓶中液体体积一般不超过容积的2/3，不少于1/3。',
          source: 'example.edu.cn'
        }
      ]
    });

    const reasoningIdx = systemPrompt.indexOf('"reasoning"');
    const answersIdx = systemPrompt.indexOf('"answers"');
    expect(reasoningIdx).toBeGreaterThan(-1);
    expect(answersIdx).toBeGreaterThan(reasoningIdx);
    expect(userPrompt).toContain('[联网检索参考资料]');
    expect(userPrompt).toContain('2/3');

    const formatted = formatProviderAnswer({
      rawText:
        '{"reasoning":"常规蒸馏瓶装液量应为容积1/3至2/3，不得超过2/3而非4/5。","answers":["错"],"confidence":0.97,"explanation":"超过2/3易暴沸冲料"}',
      questionType: 'judgement',
      options: parseOptions('A.\n对\nB.\n错'),
      multiAnswerSeparator: '#'
    });
    expect(formatted.answer).toBe('错');
    expect(formatted.reasoning).toContain('2/3');
  });

  it('canonicalizes and tallies multi-model consensus votes across synonyms and multi-choice order', () => {
    expect(canonicalizeAnswerKey(['对'], 'judgement')).toBe('__TRUE__');
    expect(canonicalizeAnswerKey(['正确'], 'judgement')).toBe('__TRUE__');
    expect(canonicalizeAnswerKey(['错'], 'judgement')).toBe('__FALSE__');
    expect(canonicalizeAnswerKey(['不正确'], 'judgement')).toBe('__FALSE__');
    expect(canonicalizeAnswerKey(['UDP', 'TCP'], 'multiple')).toBe(
      canonicalizeAnswerKey(['TCP', 'UDP'], 'multiple')
    );

    const agreed = tallyConsensusVotes([
      {
        providerId: 'p1',
        providerName: 'M1',
        answer: '错',
        answerParts: ['错'],
        canonicalKey: canonicalizeAnswerKey(['错'], 'judgement'),
        confidence: 0.9,
        latencyMs: 100
      },
      {
        providerId: 'p2',
        providerName: 'M2',
        answer: '错误',
        answerParts: ['错误'],
        canonicalKey: canonicalizeAnswerKey(['错误'], 'judgement'),
        confidence: 0.94,
        latencyMs: 120
      }
    ]);
    expect(agreed.isAgreed).toBe(true);
    expect(agreed.agreementRatio).toBe(1);

    const disagreed = tallyConsensusVotes([
      {
        providerId: 'p1',
        providerName: 'M1',
        answer: '对',
        answerParts: ['对'],
        canonicalKey: '__TRUE__',
        confidence: 0.85,
        latencyMs: 100
      },
      {
        providerId: 'p2',
        providerName: 'M2',
        answer: '错',
        answerParts: ['错'],
        canonicalKey: '__FALSE__',
        confidence: 0.92,
        latencyMs: 120
      }
    ]);
    expect(disagreed.isAgreed).toBe(false);
    expect(disagreed.agreementRatio).toBe(0.5);
  });

  it('parses Bing/DuckDuckGo HTML and supports all 4 search engines cleanly via injectable fetch', async () => {
    const bingHtml =
      '<ol id="b_results"><li class="b_algo"><h2><a href="https://baike.example.com/distill">蒸馏烧瓶装液量规范</a></h2><div class="b_caption"><p>普通蒸馏时液体体积不能超过烧瓶容积的 2/3。</p></div></li></ol>';
    const parsedBing = parseBingHtml(bingHtml, 4);
    expect(parsedBing).toHaveLength(1);
    expect(parsedBing[0]!.title).toBe('蒸馏烧瓶装液量规范');
    expect(parsedBing[0]!.snippet).toContain('2/3');

    const ddgHtml =
      '<div class="result"><div class="result__body"><a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fchem.example.org%2Frule">化学实验手册</a><a class="result__snippet">装液量不超过2/3</a></div></div>';
    const parsedDdg = parseDuckDuckGoHtml(ddgHtml, 4);
    expect(parsedDdg[0]!.url).toBe('https://chem.example.org/rule');
    expect(buildSearchQuery('【判断题】1. 普通蒸馏烧瓶装液量 [图片1]')).toBe('普通蒸馏烧瓶装液量');

    const mockFetch = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('cn.bing.com')) {
        return new Response(bingHtml, { status: 200 });
      }
      if (url.includes('zh.wikipedia.org')) {
        return new Response(
          JSON.stringify({
            query: { search: [{ title: '蒸馏', snippet: '蒸馏操作中液体通常不超过容器容积的三分之二' }] }
          }),
          { status: 200 }
        );
      }
      if (url.includes('bochaai.com')) {
        return new Response(
          JSON.stringify({
            data: {
              webPages: {
                value: [
                  {
                    name: 'Bocha 教材词条',
                    url: 'https://textbook.cn/1',
                    summary: '蒸馏液体体积不得超过2/3',
                    siteName: '化学教材网'
                  }
                ]
              }
            }
          }),
          { status: 200 }
        );
      }
      if (url.includes('tavily.com')) {
        return new Response(
          JSON.stringify({
            answer: '蒸馏烧瓶装液量不得超过容积的2/3。',
            results: [{ title: 'Tavily 资料', url: 'https://sci.org/a', content: '不超过2/3' }]
          }),
          { status: 200 }
        );
      }
      if (url.includes('searx.local')) {
        return new Response(
          JSON.stringify({
            results: [{ title: 'SearXNG 命中', url: 'https://docs.local/1', content: '2/3规范', engine: 'bing' }]
          }),
          { status: 200 }
        );
      }
      return new Response('', { status: 404 });
    };

    const svc = new WebSearchService(mockFetch);
    const freeRes = await svc.search({ query: '蒸馏烧瓶', engine: 'free-web', maxResults: 4 });
    expect(freeRes.ok).toBe(true);
    expect(freeRes.results.length).toBeGreaterThanOrEqual(2);

    const bochaRes = await svc.search({ query: '蒸馏烧瓶', engine: 'bocha', apiKey: 'bocha-k' });
    expect(bochaRes.ok).toBe(true);
    expect(bochaRes.results[0]!.source).toBe('化学教材网');

    const tavilyRes = await svc.search({ query: '蒸馏烧瓶', engine: 'tavily', apiKey: 'tvly-k' });
    expect(tavilyRes.ok).toBe(true);
    expect(tavilyRes.results[0]!.snippet).toContain('2/3');

    const searxRes = await svc.search({
      query: '蒸馏烧瓶',
      engine: 'searxng',
      baseUrl: 'http://searx.local:8080'
    });
    expect(searxRes.ok).toBe(true);
    expect(searxRes.results[0]!.title).toBe('SearXNG 命中');
  });

  it('handles Chaoxing extended types gracefully without throwing', () => {
    expect(normalizeQuestionType('fill')).toBe('completion');
    expect(normalizeQuestionType('line')).toBe('unknown');
    expect(normalizeQuestionType('sort')).toBe('unknown');
  });
});

describe('Similarity Engine', () => {
  it('scores near-duplicate Chinese questions high and unrelated questions low', () => {
    const a = normalizeQuestion('1. 中华人民共和国的首都是下列哪座城市？');
    const b = normalizeQuestion('中华人民共和国的首都是哪座城市');
    const c = normalizeQuestion('计算机网络OSI七层模型的最高层是什么');

    expect(computeQuestionSimilarity(a, b)).toBeGreaterThan(0.8);
    expect(computeQuestionSimilarity(a, c)).toBeLessThan(0.25);
  });
});

describe('Answer Formatter', () => {
  const sampleOpts = parseOptions('A. 北京\nB. 上海\nC. 广州\nD. 深圳');

  it('maps single-choice letter output back to exact candidate option text', () => {
    const res = formatProviderAnswer({
      rawText: '<think>首都显然是北京</think>\n```json\n{"answers":["A"],"confidence":0.98,"explanation":"北京是首都"}\n```',
      questionType: 'single',
      options: sampleOpts,
      multiAnswerSeparator: '#'
    });
    expect(res.answer).toBe('北京');
    expect(res.answerParts).toEqual(['北京']);
    expect(res.confidence).toBe(0.98);
    expect(res.explanation).toBe('北京是首都');
  });

  it('maps compact multiple-choice letters and joins with #', () => {
    const opts = parseOptions('A. TCP\nB. UDP\nC. HTTP\nD. IP');
    const res = formatProviderAnswer({
      rawText: '{"answers":["AB"],"confidence":0.95}',
      questionType: 'multiple',
      options: opts,
      multiAnswerSeparator: '#'
    });
    expect(res.answer).toBe('TCP#UDP');
    expect(res.answerParts).toEqual(['TCP', 'UDP']);
  });

  it('falls back to === separator when an option contains #', () => {
    const opts = parseOptions('A. C#\nB. F#\nC. Java');
    const res = formatProviderAnswer({
      rawText: '{"answers":["C#","F#"],"confidence":0.95}',
      questionType: 'multiple',
      options: opts,
      multiAnswerSeparator: '#'
    });
    expect(res.answer).toBe('C#===F#');
    expect(res.answerParts).toEqual(['C#', 'F#']);
  });

  it('normalizes judgement answers including negation phrases like 不正确 without inversion', () => {
    for (const positive of ['{"answers":["True"]}', '{"answer":"正确"}', '该说法正确', '确定']) {
      const res = formatProviderAnswer({
        rawText: positive,
        questionType: 'judgement',
        options: [],
        multiAnswerSeparator: '#'
      });
      expect(res.answer).toBe('正确');
    }

    for (const negative of [
      '答案：错误',
      '{"answer":"不正确"}',
      '{"answers":["不正确的"]}',
      '该说法不正确',
      '不对',
      '不是的',
      '非'
    ]) {
      const res = formatProviderAnswer({
        rawText: negative,
        questionType: 'judgement',
        options: [],
        multiAnswerSeparator: '#'
      });
      expect(res.answer).toBe('错误');
    }
  });

  it('preserves single-choice and completion answers containing # such as C# and #include', () => {
    const opts = parseOptions('A. C#\nB. Java\nC. Python\nD. Rust');
    const singleJson = formatProviderAnswer({
      rawText: '{"answer":"C#","confidence":0.97}',
      questionType: 'single',
      options: opts,
      multiAnswerSeparator: '#'
    });
    expect(singleJson.answer).toBe('C#');

    const singlePlain = formatProviderAnswer({
      rawText: 'C#',
      questionType: 'single',
      options: opts,
      multiAnswerSeparator: '#'
    });
    expect(singlePlain.answer).toBe('C#');

    const compHash = formatProviderAnswer({
      rawText: '{"answer":"#include","confidence":0.95}',
      questionType: 'completion',
      options: [],
      multiAnswerSeparator: '#'
    });
    expect(compHash.answer).toBe('#include');
  });

  it('joins multi-blank completion answers cleanly', () => {
    const res = formatProviderAnswer({
      rawText: '{"answers":["传输层","网络层"],"confidence":0.92}',
      questionType: 'completion',
      options: [],
      multiAnswerSeparator: '#'
    });
    expect(res.answer).toBe('传输层#网络层');
  });
});

describe('HTTP Bank Path Extractor & Crypto Vault', () => {
  it('extracts nested dot and bracket paths accurately', () => {
    const payload = { code: 1, data: { items: [{ ans: 'TCP#UDP' }] } };
    expect(getByPath(payload, 'data.items[0].ans')).toBe('TCP#UDP');
    expect(getByPath(payload, 'code')).toBe(1);
    expect(getByPath(payload, 'data.missing.field')).toBeUndefined();
  });

  it('encrypts & decrypts API keys persistently across restarts and masks secrets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ocs-vault-'));
    try {
      const vault1 = SecretVault.fromDataDir(dir);
      const cipher = vault1.encrypt('sk-proj-1234567890abcdef');
      expect(cipher.startsWith('enc:v1:')).toBe(true);
      expect(cipher).not.toContain('1234567890');

      const vault2 = SecretVault.fromDataDir(dir);
      expect(vault2.decrypt(cipher)).toBe('sk-proj-1234567890abcdef');

      expect(maskSecret('sk-proj-1234567890abcdef')).toBe('sk-****cdef');
      expect(maskSecret('short')).toBe('****');
      expect(maskSecret('')).toBe('');
      expect(timingSafeTokenEquals('secret-1', 'secret-1')).toBe(true);
      expect(timingSafeTokenEquals('secret-1', 'secret-2')).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('ConcurrencyLimiter', () => {
  it('strictly caps in-flight executions without bursting queued waiters', async () => {
    const limiter = new ConcurrencyLimiter(2);
    let inFlight = 0;
    let maxInFlight = 0;

    await Promise.all(
      Array.from({ length: 8 }, () =>
        limiter.run(async () => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((r) => setTimeout(r, 15));
          inFlight -= 1;
        })
      )
    );

    expect(maxInFlight).toBe(2);
    expect(limiter.getStats()).toEqual({ active: 0, queued: 0, maxConcurrency: 2 });
  });
});

describe('OCS Config Generator & Validator', () => {
  it('generates distinct image-hashed cache keys for two different image questions and cleans OCS 4.x sentinels', () => {
    const img1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const img2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

    const q1 = sanitizeInput({
      title: '计算下列公式的值',
      type: 'single',
      images: [img1],
      suggestionTitle: '计算下列公式的值 [图片1]'
    });
    const q2 = sanitizeInput({
      title: '计算下列公式的值',
      type: 'single',
      images: [img2],
      suggestionTitle: '计算下列公式的值 [图片1]'
    });

    expect(q1.images).toHaveLength(1);
    expect(q2.images).toHaveLength(1);
    expect(q1.normalizedQuestion).toContain('#img:');
    expect(q2.normalizedQuestion).toContain('#img:');
    expect(q1.normalizedQuestion).not.toBe(q2.normalizedQuestion);

    // OCS 4.x literal "undefined" sentinels degrade cleanly
    const ocs4 = sanitizeInput({
      title: '纯文字题目',
      type: 'single',
      images: [],
      suggestionTitle: 'undefined',
      suggestionOptions: 'undefined'
    });
    expect(ocs4.images).toEqual([]);
    expect(ocs4.suggestionTitle).toBe('');
    expect(ocs4.suggestionOptions).toEqual([]);
    expect(ocs4.normalizedQuestion).not.toContain('#img:');
  });

  it('preserves [图片N] option answers for single and multiple image-option questions', () => {
    const imgOpts = parseOptions('A. [图片2]\nB. [图片3]\nC. [图片4]');
    const byLetter = formatProviderAnswer({
      rawText: '{"answers":["A"],"confidence":0.95}',
      questionType: 'single',
      options: imgOpts,
      multiAnswerSeparator: '#'
    });
    expect(byLetter.answer).toBe('[图片2]');

    const byMarker = formatProviderAnswer({
      rawText: '{"answers":["[图片3]"],"confidence":0.95}',
      questionType: 'single',
      options: imgOpts,
      multiAnswerSeparator: '#'
    });
    expect(byMarker.answer).toBe('[图片3]');

    const multiMarkers = formatProviderAnswer({
      rawText: '{"answers":["A","C"],"confidence":0.94}',
      questionType: 'multiple',
      options: imgOpts,
      multiAnswerSeparator: '#'
    });
    expect(multiMarkers.answer).toBe('[图片2]#[图片4]');
  });

  it('generates strictly valid OCS AnswererWrapper JSON with default image/formula optimization and zero security warnings', () => {
    // Verify schema default enables includeMultimodal = true
    const defaults = ocsConfigGenerateSchema.parse({});
    expect(defaults.method).toBe('post');
    expect(defaults.includeMultimodal).toBe(true);

    const generated = generateOcsConfig(
      {
        ...defaults,
        name: 'OCS Answer 本地智能题库',
        host: '127.0.0.1',
        port: 3721
      },
      'my-local-token'
    );

    const parsed = JSON.parse(generated.jsonText) as Array<Record<string, unknown>>;
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.method).toBe('post');
    expect(parsed[0]!.contentType).toBe('json');
    expect('namespace' in parsed[0]!).toBe(false);
    expect((parsed[0]!.headers as Record<string, string>)['X-OCS-Token']).toBe('my-local-token');
    expect((parsed[0]!.data as Record<string, unknown>).images).toEqual({
      handler: 'return (env) => env.images || []'
    });
    expect((parsed[0]!.data as Record<string, unknown>).suggestion_title).toBe('${suggestion_title}');
    expect((parsed[0]!.data as Record<string, unknown>).suggestion_options).toBe('${suggestion_options}');
    expect(generated.imageOptimizeSupported).toBe(true);
    expect(isAnswererWrappersSupportImageOptimize(parsed)).toBe(true);

    const validation = validateOcsConfigJson(generated.jsonText);
    expect(validation.valid).toBe(true);
    expect(validation.imageOptimizeSupported).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(validation.warnings).toEqual([]);
    expect(validation.sampleHandlerCheck?.passed).toBe(true);

    // GET config does not pass OCS 5.x imageOptimize check
    const getCfg = generateOcsConfig({ ...defaults, method: 'get' }, '');
    expect(getCfg.imageOptimizeSupported).toBe(false);
    const getVal = validateOcsConfigJson(getCfg.jsonText);
    expect(getVal.valid).toBe(true);
    expect(getVal.imageOptimizeSupported).toBe(false);
    expect(getVal.warnings.some((w) => w.includes('图片/公式优化'))).toBe(true);

    // Evaluate DEFAULT_OCS_HANDLER directly
    const hitEval = evaluateOcsHandler(DEFAULT_OCS_HANDLER, {
      code: 1,
      question: '测试题',
      answer: 42, // intentionally numeric to verify String() safety guard
      msg: 'ok',
      ai: true,
      cache: false
    });
    expect(hitEval.ok).toBe(true);
    expect(hitEval.output).toEqual(['测试题', '42', { ai: true, cache: false }]);

    const missEval = evaluateOcsHandler(DEFAULT_OCS_HANDLER, {
      code: 0,
      question: '',
      answer: '',
      msg: '未配置模型'
    });
    expect(missEval.ok).toBe(true);
    expect(missEval.output).toEqual(['未配置模型', undefined]);
  });
});
