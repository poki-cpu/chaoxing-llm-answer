// ==UserScript==
// @name         🥇超星学习通｜知到智慧树--网课小助手（大模型答题版）
// @namespace    noshuang
// @version      1.0.0
// @author       isMobile
// @description  学习通与智慧树增强版。可控的章节播放、题目复核、模型和自备题库设置，支持深浅主题与键盘操作。
// @license      MIT
// @homepageURL  https://github.com/poki-cpu/chaoxing-llm-answer
// @supportURL   https://github.com/poki-cpu/chaoxing-llm-answer/issues
// @updateURL    https://raw.githubusercontent.com/poki-cpu/chaoxing-llm-answer/main/chaoxing-llm-answer.user.js
// @downloadURL  https://raw.githubusercontent.com/poki-cpu/chaoxing-llm-answer/main/chaoxing-llm-answer.user.js
// @icon         data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext x='50' y='54' text-anchor='middle' dominant-baseline='central' font-size='82' font-family='Apple Color Emoji,Segoe UI Emoji,Noto Color Emoji,sans-serif'%3E%F0%9F%92%AF%3C/text%3E%3C/svg%3E
// @match        *://*.chaoxing.com/*
// @match        *://*.edu.cn/mycourse/studentstudy*
// @match        *://*.edu.cn/mycourse/stu?*
// @match        *://*.edu.cn/mooc2/work/dowork*
// @match        *://*.edu.cn/exam-ans/exam*
// @match        *://*.nbdlib.cn/*
// @match        *://*.hnsyu.net/*
// @match        *://*.gdhkmooc.com/*
// @match        *://*.zhihuishu.com/*
// @resource     ttf               https://www.forestpolice.org/ttf/2.0/table.json
// @connect      api.deepseek.com
// @connect      api.moonshot.cn
// @connect      dashscope.aliyuncs.com
// @connect      open.bigmodel.cn
// @connect      api.siliconflow.cn
// @connect      ark.cn-beijing.volces.com
// @connect      api.openai.com
// @connect      api-inference.modelscope.cn
// @connect      *
// @grant        GM_getResourceText
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @grant        GM_registerMenuCommand
// @noframes
// @run-at       document-end
// ==/UserScript==

/* 基于 isMobile 发布的 MIT 版 0.7.8 修改。学习助手本地增强版，独立维护。 */
(function() {
'use strict';
if (window.top!==window.self || !route() || document.getElementById('course-helper-local')) return;

// video
const readVideoQuiz = (doc) => {
  const root = doc.querySelector(".tkTopic");
  if (!root || !root.querySelector("li.ans-videoquiz-opt"))
    return null;
  const titleElement = root.querySelector(".tkItem_title");
  const title = String(titleElement ? titleElement.textContent : "").replace(/\s+/g, " ").trim();
  const optionElements = Array.from(root.querySelectorAll("li.ans-videoquiz-opt"));
  const optionsText = optionElements.map((element) => {
    const label = element.querySelector("label") || element;
    const text = String(label.textContent || "").replace(/\s+/g, " ").trim();
    return stripOptionLabelPrefix(text) || text;
  });
  if (!title || !optionsText.length)
    return null;
  const typeLabelElement = root.querySelector(".tkTopic_title");
  const typeLabel = typeLabelElement ? String(typeLabelElement.textContent || "") : "";
  const isJudgement = /判断/.test(typeLabel) || optionsText.length === 2 && optionsText.every((text) => /^(对|错|正确|错误|是|否|√|×)$/.test(String(text).trim()));
  const isMultiple = !isJudgement && (Boolean(root.querySelector('input[type="checkbox"]')) || /多选题/.test(String(root.textContent || "")));
  return { root, title, optionElements, optionsText, type: isJudgement ? "3" : isMultiple ? "1" : "0" };
};
const normalizeVideoRate = (value) => {
  const rate = Number(value);
  if (!Number.isFinite(rate) || rate <= 1)
    return 1;
  return Math.min(2, Math.round(rate * 4) / 4);
};

// core
const CFG = 'coursePanel.settings.v1', LAYOUT = 'coursePanel.layout.v1';
const baseDefaults = {
  strategy: 'llm_first', baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat',
  bankUrl: '', token: '', temperature: 0.2, timeout: 60, maxTokens: 0, vision: false,
  low: 5, high: 8, similarity: 85, threshold: 85, rate: 1, muted: true,
  autoStart: false, autoNext: false, autoSubmit: false, onlyQuestions: false,
  examNext: false, zhsNext: false, quiz: false, fill: true
};
const ranges = {
  temperature: [0,2], timeout: [5,300], maxTokens: [0,131072], low: [1,120],
  high: [1,120], threshold: [1,100], similarity: [1,100], rate: [1,2]
};
const strategies = ['llm_first','llm_only','tiku_first','tiku_only'];
const clamp = (v,lo,hi) => Math.max(lo,Math.min(hi,v));
const storageErrors = new Set();
const read = key => {
  try {
    const value = GM_getValue(key, null);
    return typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    storageErrors.add(key);
    return null;
  }
};
const write = (key, value) => {
  try {
    GM_setValue(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
};
function normalize(raw = {}) {
  const result = {...baseDefaults};
  for (const [field, defaultValue] of Object.entries(baseDefaults)) {
    const val = raw?.[field];
    if (typeof val === 'number' && ranges[field] && Number.isFinite(val))
      result[field] = clamp(val,...ranges[field]);
    else if (typeof val === 'boolean' && typeof defaultValue === 'boolean') result[field] = val;
    else if (typeof val === 'string' && typeof defaultValue === 'string') result[field] = val.trim();
  }
  if (!strategies.includes(result.strategy)) result.strategy = baseDefaults.strategy;
  if (result.high < result.low) [result.low,result.high] = [result.high,result.low];
  result.rate = normalizeVideoRate(result.rate);
  if (!raw?.baseUrl) result.apiKey = '';
  if (!raw?.bankUrl) result.token = '';
  return result;
}
function migrate(old) {
  const param = (items,key) => Array.isArray(items) ? items.find(p => p?.name?.includes?.(key))?.value : undefined;
  const llm = key => param(old.llm?.params,key);
  const other = key => param(old.otherParams?.params,key);
  const chapter = key => param(old.platformParams?.cx?.parts?.[0]?.params,key);
  return {
    strategy: llm('启用大模型') === false ? 'tiku_only' : llm('答题策略'),
    baseUrl: llm('接口地址'), apiKey: llm('接口地址') ? llm('API 密钥') : '', model: llm('模型名称'),
    bankUrl: old.queryApis?.[0]?.url || '', token: old.queryApis?.[0]?.url ? old.queryApis?.[0]?.token : '',
    temperature: llm('温度'), timeout: llm('超时时间'), maxTokens: llm('最大输出'),
    low: other('间隔最小'), high: other('间隔最大'), threshold: other('正确率'),
    similarity: other('相似度'), rate: chapter('视频速率'), onlyQuestions: chapter('只答题')
  };
}
let saved = read(CFG);
const legacy = !saved && (read('config') || read('globalConfig'));
let config = normalize(saved || (legacy ? migrate(legacy) : {}));
const layout = {...{x:null,y:null,mini:false,theme:'system'}, ...read(LAYOUT)};
if (!['system','light','dark'].includes(layout.theme)) layout.theme = 'system';
const pageWindow = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
function route() {
  const path = location.pathname.toLowerCase();
  if (/(\.|^)zhihuishu\.com$/i.test(location.hostname)) return path.endsWith('/stuexamweb.html') ? 'zhs' : '';
  if (path.includes('/mycourse/studentstudy')) return 'chapter';
  if (path.includes('/mooc2/work/dowork')) return 'work';
  if (path.includes('/exam-ans/exam')) return 'exam';
  if (path.endsWith('/mycourse/stu')) return 'catalog';
  return '';
};
const kinds = {chapter:'章节学习',work:'课程作业',exam:'考试页面',zhs:'智慧树答题',catalog:'课程目录'};
const state = {
  kind: route(), tab:'home', logs:[], questions:[], course:'', activity:'就绪', detail:'',
  done:0,total:0,unit:'任务点', busy:false, issue:false,media:null, run:null,
  filter:'all', logFilter:'all', page:0
};
function scrub(value) {
  let text = String(value ?? '').replace(IMAGE_TAG_RE,'[图片]');
  for (const key of [config.apiKey, config.token]) if (key) text = text.split(key).join('••••');
  return text.replace(/Bearer\s+\S+|sk-[a-zA-Z0-9_-]{8,}/gi,'••••');
}
function log(message, type='info') {
  const time = new Date().toTimeString().slice(0,8);
  state.logs.unshift({time,message:scrub(message).slice(0,600),type});
  state.logs.length = Math.min(150,state.logs.length);
  paint('logs');
}
function status(activity,detail='') {
  state.activity = activity;
  state.detail = detail;
  paint();
}
const delayMs = () => Math.round(1000 * (config.low + Math.random() * (config.high - config.low)));
const cancelled = () => new DOMException('任务已停止','AbortError');
const isAbort = error => error?.name === 'AbortError';
function check(ctx) {
  if (ctx.signal.aborted || !ctx.current()) throw cancelled();
}
function wait(ms,ctx) {
  check(ctx);
  return new Promise((resolve,reject) => {
    const abort = () => { clearTimeout(timer); reject(cancelled()); };
    const timer = setTimeout(() => {
      ctx.signal.removeEventListener('abort',abort);
      if (!ctx.current()) return reject(cancelled());
      resolve();
    },ms);
    ctx.signal.addEventListener('abort',abort,{once:true});
  });
}
function endpoint(value, isModel=true) {
  let url;
  try { url = new URL(value); } catch { throw Error('请填写完整的接口地址'); }
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    throw Error('接口需使用 HTTPS，本机服务可用 HTTP');
  if (url.username || url.password || url.search || url.hash) throw Error('请移除地址中的凭据、参数和锚点');
  return isModel ? url.href.replace(/\/+$/,'').replace(/\/chat\/completions$/i,'') : url.origin;
}
function sources(c=config) {
  let model = false, bank = false;
  try { model = !!(c.model && c.apiKey && endpoint(c.baseUrl)); } catch {}
  try { bank = !!endpoint(c.bankUrl,false); } catch {}
  const order = {
    llm_first:['model','bank'],llm_only:['model'], tiku_first:['bank','model'],tiku_only:['bank']
  };
  return order[c.strategy].filter(key => key === 'model' ? model : bank);
}

// format
const EXACT_SEARCH_PATH = "/api/open/v1/search/exact";
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const apiError = (message, status) => ({
  success: false,
  data: null,
  error: {
    code: status && status >= 400 ? `HTTP_${status}` : "CLIENT_ERROR",
    message,
    details: null
  },
  meta: null
});
const parseExactResponse = (payload, _status, _question) => {
  if (!isObject(payload) || typeof payload.success !== "boolean" || !("data" in payload) || !("error" in payload) || !("meta" in payload)) {
    return apiError("接口响应格式不正确");
  }
  return payload;
};
const getAnswerValues = (response, question) => {
  var _a;
  if (!response?.success || !response.data || !Array.isArray(response.data.items))
    return null;
  const items = response.data.items;
  const stem = ((_a = question.searchText) == null ? void 0 : _a.stem) ?? question.title;
  const matches = items.filter(item=>item && (item.stem===stem || (items.length===1 && !item.stem)));
  const answer = matches.length === 1 ? matches[0].answer : null;
  if (!answer || !Array.isArray(answer.values) || answer.values.length === 0)
    return null;
  if (answer.kind === "none" || answer.kind === "missing")
    return null;
  return answer.values;
};
const LLM_QUESTION_TYPE_LABELS = {
  "0": "单选题",
  "1": "多选题",
  "2": "填空题",
  "3": "判断题",
  "4": "简答题",
  "6": "简答题",
  "8": "其他"
};
const LLM_CONFIDENCE_LABELS = {
  high: "高",
  medium: "中",
  low: "低",
  tiku: "题库"
};
const LLM_ANSWER_SYSTEM_PROMPT = [
  "你是一位严谨的课程答题助手：先核对题意和选项，再给出最可能的正确答案。",
  "输出格式：先用不超过两句话说明判断依据，然后在最后输出一个 JSON 对象；JSON 必须是整段回答的最后内容，之后不要再写任何文字。",
  'JSON 固定格式：{"answers": ["B"], "choice": 2, "confidence": "high", "unsure": false}',
  "字段说明：answers 是答案数组；choice 是选择题所选项的序号（从 1 开始，非选择题填 0）；confidence 只能是 high / medium / low；unsure 为 true 表示题目信息不足、无法判断。",
  "作答规则：",
  "1. 选择题（单选、多选）的选项已按顺序编号为 A、B、C、D…，answers 里必须只放选项字母，不要放选项内容，也不要附加任何其它文字；choice 必须填出所选选项的序号，两者要一致。",
  '2. 单选题只给一个字母，例如 {"answers": ["B"], "choice": 2, "confidence": "high", "unsure": false}；多选题按字母升序给出全部正确选项，例如 {"answers": ["A", "C"], "choice": 1, "confidence": "high", "unsure": false}。',
  '3. 判断题只给 "对" 或 "错"，不要用字母回答。',
  "4. 填空题按空位顺序给出每个空的答案，有几个空就给几个元素。",
  "5. 简答题给出完整答案文本，作为数组的第一个元素。",
  "6. 信息足够就明确作答；只有题干残缺、图片看不清、缺少材料或确实无法判断时，才把 unsure 设为 true、answers 设为空数组，不要硬猜。"
].join("\n");
const isChoiceQuestionType = (type) => ["0", "1", "单选题", "多选题"].includes(type);
const isJudgementQuestionType = (type) => ["3", "判断题"].includes(type);
const buildLlmChatUrl = (baseUrl) => {
  const base = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(base))
    return base;
  return `${base}/chat/completions`;
};
const IMAGE_TAG_RE = /<img\b[^>]*?\bsrc\s*=\s*["']?([^"'\s>]+)["']?[^>]*>/gi;
const resolveImageUrl = (src, baseUrl) => {
  const text = String(src || "").trim();
  if (!text)
    return "";
  if (/^data:/i.test(text))
    return text;
  try {
    return new URL(text, baseUrl || location.href).toString();
  } catch (error) {
    return text;
  }
};
const stripImageTagsForPrompt = (text, images, baseUrl) => String(text ?? "").replace(IMAGE_TAG_RE, (_whole, src) => {
  const key = resolveImageUrl(src, baseUrl);
  if (!key)
    return "";
  let index = images.indexOf(key);
  if (index < 0) {
    images.push(key);
    index = images.length - 1;
  }
  return `［图${index + 1}］`;
});
const COURSE_CONTEXT_SELECTORS = [".chapter_title", ".prev_title", ".mark_title", ".posCatalog_name", ".catalog_title", ".chapterName", ".course-title", ".courseName", "#prev_tit", "h1"];
const BORING_CONTEXT_RE = /^(?:超星学习通|学习通|泛雅|作业详情|作业|考试|章节测验|章节测试|答题|智慧树|知到|首页)$/;
const pickCourseContext = (doc) => {
  if (!doc)
    return "";
  const parts = [];
  const push = (value) => {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    if (!text || text.length > 80 || BORING_CONTEXT_RE.test(text))
      return;
    if (parts.some((item) => item.includes(text) || text.includes(item)))
      return;
    parts.push(text);
  };
  try {
    push(doc.title);
  } catch (error) {
  }
  for (const selector of COURSE_CONTEXT_SELECTORS) {
    try {
      const element = doc.querySelector(selector);
      if (element && element.textContent)
        push(element.textContent);
    } catch (error) {
    }
  }
  return parts.slice(0, 2).join(" · ").slice(0, 100);
};
const buildLlmMessages = (question) => {
  const type = String(question?.type ?? "");
  const baseUrl = question?.baseUrl || (typeof location !== "undefined" ? location.href : "");
  const images = [];
  const stem = stripImageTagsForPrompt(question?.searchText?.stem ?? question?.title ?? "", images, baseUrl);
  const rawOptions = question?.optionsText ?? question?.searchText?.options ?? [];
  const options = Array.isArray(rawOptions) ? rawOptions.map((option) => stripImageTagsForPrompt(option, images, baseUrl)) : [];
  const optionCount = options.length;
  const lines = [];
  const context = String(question?.context || "").trim();
  if (context)
    lines.push(`来源：${context}`);
  lines.push(`题型：${LLM_QUESTION_TYPE_LABELS[type] || type || "未知"}`);
  lines.push(`题目：${stem}`);
  if (optionCount) {
    lines.push("选项：");
    options.forEach((option, index) => lines.push(`${String.fromCharCode(65 + index)}. ${option}`));
  }
  if (isChoiceQuestionType(type)) {
    lines.push(optionCount ? `本题是选择题，选项编号为 A~${String.fromCharCode(65 + optionCount - 1)}，请从这些编号里选。` : "本题是选择题，请按选项顺序用 A、B、C、D 作答。");
    lines.push('必须从这些编号里选出确定的选项：answers 里放字母，choice 里放序号（从 1 开始），例如 {"answers": ["B"], "choice": 2, "confidence": "high", "unsure": false}；多选题按字母升序给出全部正确选项。');
  } else if (isJudgementQuestionType(type)) {
    lines.push('本题是判断题，只回答 "对" 或 "错"。');
  } else {
    lines.push("请按题意或空位顺序给出答案文本。");
  }
  if (images.length)
    lines.push(`题目里有 ${images.length} 张图片，按出现顺序编号为 图1 … 图${images.length}；如果本条消息没有附带图片，就只能依据文字判断，信息不足时请把 unsure 设为 true。`);
  return {
    messages: [
      { role: "system", content: LLM_ANSWER_SYSTEM_PROMPT },
      { role: "user", content: lines.join("\n") }
    ],
    images
  };
};
const normalizeLlmConfidence = (value) => {
  const text = String(value ?? "").trim().toLowerCase();
  if (["high", "高", "确定", "sure", "very high"].includes(text))
    return "high";
  if (["low", "低", "不确定", "unsure", "very low"].includes(text))
    return "low";
  if (["medium", "中", "一般", "mid"].includes(text))
    return "medium";
  return "medium";
};
const CN_OPTION_NUMERALS = { "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10 };
const toOptionNumber = (token) => {
  const text = String(token ?? "").trim();
  if (/^[0-9]{1,2}$/.test(text))
    return Number(text);
  if (text.length === 1 && CN_OPTION_NUMERALS[text])
    return CN_OPTION_NUMERALS[text];
  if (/^十[一二三四五六七八九]$/.test(text))
    return 10 + CN_OPTION_NUMERALS[text[1]];
  if (/^[一二三四五六七八九]十$/.test(text))
    return CN_OPTION_NUMERALS[text[0]] * 10;
  return 0;
};
const parseChoiceOrdinal = (value) => {
  const text = String(value ?? "").trim().replace(/^第\s*/, "").replace(/\s*(?:个|项|条|选项)$/, "");
  if (!text)
    return 0;
  if (/^[A-Za-z]$/.test(text))
    return text.toUpperCase().charCodeAt(0) - 64;
  return toOptionNumber(text);
};
const normalizeParsedLlmAnswer = (parsed) => {
  const answers = Array.isArray(parsed?.answers) ? parsed.answers.map((value) => String(value ?? "").trim()).filter(Boolean) : [];
  const numericChoice = Number(parsed?.choice);
  const choice = Number.isInteger(numericChoice) ? numericChoice : parseChoiceOrdinal(parsed?.choice);
  const hasChoice = Number.isInteger(choice) && choice >= 1;
  return {
    answers,
    choice,
    confidence: normalizeLlmConfidence(parsed?.confidence),
    unsure: /^(true|1|yes)$/i.test(String(parsed?.unsure)) || answers.length === 0 && !hasChoice
  };
};
const parseLlmAnswerJson = (content) => {
  const text = String(content ?? "").replace(/^\uFEFF/, "").trim();
  if (!text)
    return null;
  const withoutFence = text.replace(/^```[a-zA-Z]*\s*/, "").replace(/```\s*$/, "").trim();
  const candidates = [withoutFence, text];
  const start = withoutFence.indexOf("{");
  const end = withoutFence.lastIndexOf("}");
  if (start >= 0 && end > start)
    candidates.push(withoutFence.slice(start, end + 1));
  const answerBlocks = withoutFence.match(/\{\s*"answers"\s*:\s*\[[^\]]*\]\s*\}/g);
  if (answerBlocks && answerBlocks.length)
    candidates.push(answerBlocks[answerBlocks.length - 1]);
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (Array.isArray(parsed?.answers))
        return normalizeParsedLlmAnswer(parsed);
      if (typeof parsed?.answer === "string")
        return normalizeParsedLlmAnswer({ ...parsed, answers: [parsed.answer] });
    } catch (error) {
      continue;
    }
  }
  const plain = withoutFence.replace(/^["'`]+|["'`]+$/g, "").trim();
  return plain && plain.length <= 60 ? normalizeParsedLlmAnswer({ answers: [plain] }) : null;
};
const toAsciiOptionLetters = (value) => String(value ?? "").replace(/[\uFF21-\uFF3A\uFF41-\uFF5A]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 65248));
const stripOptionLabelPrefix = (text) => String(text ?? "").replace(/^\s*[A-Za-z]\s*[.．、,，:：)）\]】]\s*/, "").trim();
const normalizeOptionForMatch = text => stripOptionLabelPrefix(String(text ?? "").replace(IMAGE_TAG_RE,"")).normalize('NFKC').replace(/[\s\u00a0]+/g,"").replace(/[。！？]+$/g,"");
const getOptionSimilarity = (left, right) => {
  if (!left || !right)
    return 0;
  if (left === right)
    return 100;
  if (left.length * right.length > 500000) return 0;
  const leftChars = Array.from(left);
  const rightChars = Array.from(right);
  const distances = Array.from({ length: leftChars.length + 1 }, (_, index) => index);
  rightChars.forEach((rightChar, rightIndex) => {
    let previous = distances[0];
    distances[0] = rightIndex + 1;
    leftChars.forEach((leftChar, leftIndex) => {
      const current = distances[leftIndex + 1];
      distances[leftIndex + 1] = leftChar === rightChar ? previous : Math.min(previous, distances[leftIndex], current) + 1;
      previous = current;
    });
  });
  const maxLength = Math.max(leftChars.length, rightChars.length);
  return maxLength ? (1 - distances[leftChars.length] / maxLength) * 100 : 0;
};
const findOptionIndexByText = (optionsText, value) => {
  const target = normalizeOptionForMatch(value);
  if (!target)
    return null;
  let bestIndex = null;
  let bestScore = 0;
  optionsText.forEach((option, index) => {
    const optionText = normalizeOptionForMatch(option);
    if (!optionText)
      return;
    let score = getOptionSimilarity(optionText, target);
    if (optionText === target)
      score = 100;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
    } else if (score === bestScore) bestIndex=null;
  });
  return bestScore >= config.similarity ? bestIndex : null;
};
const findExactOptionIndex = (optionsText, value) => {
  const target = normalizeOptionForMatch(value);
  if (!target)
    return null;
  for (let index = 0; index < optionsText.length; index++) {
    if (normalizeOptionForMatch(optionsText[index]) === target)
      return index;
  }
  return null;
};
const extractChoiceIndexes = (value, optionCount) => {
  const text = toAsciiOptionLetters(value).replace(/\u3000/g, " ").trim();
  if (!text)
    return [];
  const limit = Number.isInteger(optionCount) && optionCount > 0 ? Math.min(optionCount, 26) : 26;
  const indexes = [];
  const pushLetter = (letter) => {
    const index = String(letter || "").toUpperCase().charCodeAt(0) - 65;
    if (index >= 0 && index < limit && !indexes.includes(index))
      indexes.push(index);
  };
  const compact = text.replace(/[（(【\[]/g, "(").replace(/[）)】\]]/g, ")");
  if (/^[A-Za-z](?:[\s,，、;；\/|和与或+]*[A-Za-z])*$/.test(compact)) {
    compact.toUpperCase().replace(/[^A-Z]/g, "").split("").forEach(pushLetter);
    return indexes;
  }
  const labelled = compact.match(/(?:正确答案|正确选项|答案|应选|选择|选项|选)\s*(?:是|为|[:：=])?\s*([A-Za-z][A-Za-z\s,，、;；\/|和与或+]*)/);
  if (labelled) {
    (labelled[1].toUpperCase().match(/[A-Z]/g) || []).forEach(pushLetter);
    if (indexes.length)
      return indexes;
  }
  const single = compact.match(/^[\s(]*(?:第|选项)?\s*([A-Za-z])\s*(?:项|选项|个|条)?\s*[).．、,，:：]?\s*$/);
  if (single) {
    pushLetter(single[1]);
    if (indexes.length)
      return indexes;
  }
  const numeral = compact.match(/^[\s(]*(?:第|选项)?\s*([0-9]{1,2}|[一二两三四五六七八九十]{1,3})\s*(?:个|项|条|选项)?\s*[).．、,，:：]?\s*$/);
  if (numeral) {
    const number = toOptionNumber(numeral[1]);
    if (number >= 1 && number <= limit && !indexes.includes(number - 1))
      indexes.push(number - 1);
  }
  return indexes;
};
const resolveChoiceOptionIndexes = (optionsText, value) => {
  if (!Array.isArray(optionsText) || !optionsText.length)
    return [];
  const indexes = extractChoiceIndexes(value, optionsText.length);
  if (indexes.length)
    return indexes;
  const matched = findOptionIndexByText(optionsText, value);
  return matched === null ? [] : [matched];
};
const formatChoiceOption = (index, optionText) => {
  const letter = String.fromCharCode(65 + index);
  const text = stripOptionLabelPrefix(optionText);
  return text ? `${letter}. ${text}` : letter;
};
const normalizeJudgementAnswerStrict = (value) => {
  const text = toAsciiOptionLetters(value).replace(/[\s\u3000,.，。、：:；;!！?？'"“”‘’（）()\[\]【】《》]/g, "").toLowerCase();
  const length = Array.from(text).length;
  if (!length || length > 8)
    return "";
  if (/^(对|正确|是|真|√|✓|t|true|right|yes)$/.test(text))
    return "对";
  if (/^(错|错误|不正确|不对|否|假|×|✗|f|false|wrong|no)$/.test(text))
    return "错";
  return "";
};
function resolveChoiceIndexesFromParsed(question,parsed) {
  const options = question.optionsText;
  const indexes = new Set();
  for (const answer of parsed.answers) {
    const val = toAsciiOptionLetters(answer).trim();
    const exact = /^[a-z]$/i.test(val) ? null : findExactOptionIndex(options,val);
    const matches = exact!==null ? [exact] : resolveChoiceOptionIndexes(options,val);
    if (!matches.length) return [];
    for (const index of matches) indexes.add(index);
  }
  if (!indexes.size && parsed.choice>0 && parsed.choice<=options.length) indexes.add(parsed.choice-1);
  return [...indexes].sort((a,b)=>a-b);
}
const toLlmAnswerValues = (question, parsed) => {
  const type = String(question?.type ?? "");
  const optionsText = Array.isArray(question?.optionsText) ? question.optionsText : [];
  const rawValues = Array.isArray(parsed?.answers) ? parsed.answers : [];
  const values = rawValues.map((value) => String(value ?? "").trim()).filter(Boolean);
  if (!values.length)
    return null;
  if (isJudgementQuestionType(type)) {
    const strict = normalizeJudgementAnswerStrict(values[0]);
    if (strict)
      return [strict];
    const mapped = resolveChoiceOptionIndexes(optionsText, values[0]).map((index) => normalizeJudgementAnswerStrict(optionsText[index])).find((value2) => value2 === "对" || value2 === "错");
    if (mapped)
      return [mapped];
    return null;
  }
  return values;
};
const IMAGE_MAX_COUNT = 6;
const IMAGE_MAX_BYTES = 900 * 1024;
const IMAGE_TOTAL_CHARS = 4500000;
const arrayBufferToBase64 = (buffer) => {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 32768;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
    binary += String.fromCharCode.apply(null, chunk);
  }
  return btoa(binary);
};
const guessImageMime = (src, headers) => {
  const matched = String(headers || "").match(/content-type\s*:\s*([\w/+.-]+)/i);
  if (matched && /^image\//i.test(matched[1]))
    return matched[1].toLowerCase();
  const extension = String(src || "").split("?")[0].split(".").pop()?.toLowerCase();
  const byExtension = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", svg: "image/svg+xml" };
  return byExtension[extension] || "image/jpeg";
};
const buildVisionMessages = async (built,ctx) => {
  const urls = built.images;
  const sentUrls = urls.slice(0, IMAGE_MAX_COUNT);
  const dataUrls = await Promise.all(sentUrls.map((url) => fetchImageAsDataUrl(url,ctx)));
  const parts = [];
  let attached = 0;
  let totalChars = 0;
  dataUrls.forEach((dataUrl, index) => {
    if (dataUrl && totalChars + dataUrl.length <= IMAGE_TOTAL_CHARS) {
      totalChars += dataUrl.length;
      attached += 1;
      parts.push({ type: "image_url", image_url: { url: dataUrl } });
      return;
    }
    parts.push({ type: "text", text: `［图${index + 1} 未发送（加载失败或体积过大），请忽略这张图］` });
  });
  for (let index = sentUrls.length; index < urls.length; index += 1) {
    parts.push({ type: "text", text: `［图${index + 1} 未发送（题目图片超过 ${IMAGE_MAX_COUNT} 张，只发送前 ${IMAGE_MAX_COUNT} 张），请忽略这张图］` });
  }
  if (!attached)
    return { messages: built.messages, attached: 0 };
  return {
    messages: [
      built.messages[0],
      { role: "user", content: [{ type: "text", text: String(built.messages[1].content) }, ...parts] }
    ],
    attached
  };
};

// question
class QuestionReader {
  inferQuestionTypeByStructure(questionElement, optionElements, optionTexts) {
    this.typeSource = "结构";
    const labelKind = this.readQuestionTypeLabel(questionElement);
    if (labelKind) {
      this.typeSource = "标签";
      return labelKind;
    }
    const questionCue = `${this.collectElementCueText(questionElement)} ${String(questionElement.textContent || "")}`;
    if (/多选题|多项选择|不定项|checkbox|multi/i.test(questionCue))
      return "1";
    if (this.hasCheckboxControl(questionElement, optionElements))
      return "1";
    if (this.isJudgementQuestion(questionElement, optionElements, optionTexts))
      return "3";
    if (this.hasRadioControl(questionElement, optionElements))
      return "0";
    if (optionElements.length > 0) {
      this.typeSource = "弱推断";
      return "0";
    }
    if (this.hasFillBlankControl(questionElement))
      return "2";
    if (this.hasLongTextControl(questionElement))
      return "4";
    this.typeSource = "默认";
    return "8";
  }
  readQuestionTypeLabel(questionElement) {
    const labelNodes = [];
    try {
      questionElement.querySelectorAll(".colorShallow, .fontLabel, .mark_name, .question-type, .type, [class*='typeLabel']").forEach((node) => {
        labelNodes.push(String(node.textContent || ""));
      });
    } catch (error) {
    }
    const head = String(questionElement.textContent || "").slice(0, 40);
    const labelText = `${head} ${labelNodes.join(" ")}`;
    const matched = labelText.match(/[\u3010\[（(]\s*(单选题|单项选择题|多选题|多项选择题|不定项选择题|不定项|判断题|填空题|简答题|名词解释|论述题|计算题|分析题|阅读理解|连线题|排序题)\s*[\u3011\]）)]/u);
    if (!matched)
      return "";
    const token = matched[1];
    if (/判断题/.test(token))
      return "3";
    if (/多选题|多项选择|不定项/.test(token))
      return "1";
    if (/单选题|单项选择/.test(token))
      return "0";
    if (/填空题/.test(token))
      return "2";
    if (/简答题|名词解释|论述|计算|分析|阅读/.test(token))
      return "4";
    return "";
  }
  hasFillBlankControl(questionElement) {
    const textInputs = Array.from(questionElement.querySelectorAll("input")).filter((input) => {
      const type = (input.getAttribute("type") || "text").toLowerCase();
      return ["", "text", "search", "number", "tel", "url", "email"].includes(type) && !input.disabled && !input.hidden;
    });
    const textareas = questionElement.querySelectorAll("textarea");
    const editableElements = questionElement.querySelectorAll('[contenteditable="true"]');
    const inputLikeElements = questionElement.querySelectorAll('input, textarea, [contenteditable="true"]');
    const hasBlankCue = Array.from(inputLikeElements).some((element) => {
      const attrs = [
        element.getAttribute("class") || "",
        element.getAttribute("name") || "",
        element.getAttribute("placeholder") || ""
      ].join(" ").toLowerCase();
      return attrs.includes("blank") || attrs.includes("填空");
    });
    const hasTextCue = /(?:___+|[{（\\[][^）}\\]]*[）}\\]])/.test(questionElement.textContent || "") && /填|空|blank/i.test(questionElement.textContent || "");
    return textInputs.length > 0 || editableElements.length > 0 || textareas.length > 1 || hasBlankCue || textareas.length === 1 && hasTextCue;
  }
  hasLongTextControl(questionElement) {
    return questionElement.querySelectorAll("textarea").length > 0;
  }
  hasCheckboxControl(questionElement, optionElements) {
    if (questionElement.querySelector('input[type="checkbox"]'))
      return true;
    return optionElements.some((optionElement) => this.hasControlCue(optionElement, ["checkbox", "multi", "multiple"]));
  }
  isJudgementQuestion(questionElement, optionElements, optionTexts) {
    if (optionTexts.length !== 2)
      return false;
    const judgementValues = optionTexts.map((optionText) => this.normalizeJudgementText(optionText));
    return judgementValues.includes("true") && judgementValues.includes("false") && this.hasJudgementStructureCue(questionElement, optionElements);
  }
  hasJudgementStructureCue(questionElement, optionElements) {
    const cueText = [
      this.collectElementCueText(questionElement),
      ...optionElements.map((optionElement) => this.collectElementCueText(optionElement))
    ].join(" ").toLowerCase();
    const judgementCues = [
      "judge",
      "judgement",
      "judgment",
      "truefalse",
      "true-false",
      "true_false",
      "判断",
      "对错"
    ];
    if (judgementCues.some((cue) => cueText.includes(cue)))
      return true;
    const optionAriaLabels = optionElements.map((optionElement) => {
      var _a;
      return [
        optionElement.getAttribute("aria-label"),
        (_a = optionElement.querySelector("[aria-label]")) == null ? void 0 : _a.getAttribute("aria-label")
      ].filter(Boolean).join(" ");
    }).join(" ");
    return optionAriaLabels.includes("对选择") && optionAriaLabels.includes("错选择");
  }
  hasRadioControl(questionElement, optionElements) {
    if (questionElement.querySelector('input[type="radio"]'))
      return true;
    return optionElements.some((optionElement) => this.hasControlCue(optionElement, ["radio"]));
  }
  hasControlCue(optionElement, cues) {
    const cueText = this.collectElementCueText(optionElement).toLowerCase();
    return cues.some((cue) => cueText.includes(cue));
  }
  collectElementCueText(element) {
    const cueAttributes = [
      "aria-label",
      "class",
      "data",
      "data-qtype",
      "data-question-type",
      "data-type",
      "name",
      "role",
      "type",
      "value"
    ];
    const cueElements = [
      element,
      ...Array.from(element.querySelectorAll(
        cueAttributes.map((attribute) => `[${attribute}]`).join(",")
      ))
    ];
    return cueElements.flatMap((cueElement) => cueAttributes.map((attribute) => cueElement.getAttribute(attribute) || "")).filter(Boolean).join(" ");
  }
  normalizeJudgementText(optionText) {
    const text = String(optionText || "").replace(/[.．、：\s]/g, "").toLowerCase();
    if (/^(a)?(正确|是|对|√|t|true|right)$/.test(text))
      return "true";
    if (/^(b)?(错误|否|错|×|x|f|false|wrong)$/.test(text))
      return "false";
    return "";
  }
}
function extractRawTextFromElement(element) {
  if (!element)
    return "";
  const visit = (node) => {
    if (node.nodeType === 3 || node.nodeType === 4)
      return node.nodeValue || "";
    if (node.nodeType === 11) {
      return Array.from(node.childNodes).map(visit).join("");
    }
    if (node.nodeType !== 1)
      return "";
    const current = node;
    if (current.matches("script, style, .colorShallow")) return "";
    if (current.tagName.toLowerCase() === "img") {
      const src = current.getAttribute("src");
      return src == null ? "<img>" : `<img src="${src}">`;
    }
    if (current.tagName.toLowerCase() === "br")
      return "\n";
    return Array.from(current.childNodes).map(visit).join("");
  };
  return visit(element);
}
function stripOptionLabel(text) {
  if (text == null)
    return "";
  return text.replace(/^\s*[A-Za-z]\s*[.．、:：\]\)]/, "");
}
function stripQuestionTypeLabel(text) {
  if (text == null)
    return "";
  return text.replace(/^\s*[【\[]\s*(?:(?:单选|多选|单项选择|多项选择|选择|判断|填空|简答|问答|论述|计算|分析|阅读理解|完形填空|排序|连线|其它|其他)题|名词解释)\s*[】\]]/u, "");
}
function extractJudgementToken(element, text = "") {
  const values = [text];
  if (element) {
    const collect = (candidate) => values.push(
      candidate.getAttribute("aria-label") || "",
      candidate.getAttribute("data") || "",
      candidate.getAttribute("data-value") || "",
      candidate.getAttribute("value") || "",
      candidate.getAttribute("title") || "",
      candidate.textContent || ""
    );
    collect(element);
    if (typeof element.querySelectorAll === "function") {
      element.querySelectorAll("[aria-label],[data],[data-value],[value],[title]").forEach(collect);
    }
  }
  const normalize = (value) => value.trim().toLowerCase().replace(/^[a-z0-9]+[.．、:：\]\)]\s*/i, "").replace(/[\s.．、:：()[\]{}]/g, "");
  for (const value of values) {
    const normalized = normalize(value);
    if (/^(?:正确|是|对|√|t|true|right)$/.test(normalized) || /^(?:正确|是|对)选择$/.test(normalized))
      return "对";
    if (/^(?:错误|否|错|×|x|f|false|wrong)$/.test(normalized) || /^(?:错误|否|错)选择$/.test(normalized))
      return "错";
  }
  return "";
}
const optionSelectionState = (element) => {
  if (!element || typeof element.getAttribute !== "function")
    return "unknown";
  const aria = element.getAttribute("aria-checked");
  const className = String(element.getAttribute("class") || "");
  const input = element.querySelector?.('input[type="radio"], input[type="checkbox"]');
  if (aria === "true" || input && input.checked || element.querySelector?.(".check_answer, .check_answer_dx, .is-checked, .selected") || /\b(active|checked|selected|is-checked|cur)\b/.test(className))
    return "selected";
  return aria === "false" || input ? "unselected" : "unknown";
};

// api
/* 统一收口请求，停止任务时同时释放超时计时器和脚本管理器句柄。 */
function request(options,ctx) {
  check(ctx);
  return new Promise((resolve,reject) => {
    let handle, settled = false;
    function done(error,value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ctx.signal.removeEventListener('abort',abort);
      if (error) reject(error);
      else resolve(value);
    }
    function cancel(error) {
      if (settled) return;
      done(error);
      try { handle?.abort?.(); } catch {}
    }
    const abort = () => cancel(cancelled());
    const timeout = () => cancel(Error('等待接口超时，请检查网络或增加超时时间'));
    const timer = setTimeout(timeout,options.timeout + 3000);
    ctx.signal.addEventListener('abort',abort,{once:true});
    try {
      handle = GM_xmlhttpRequest({
        ...options, anonymous:true, redirect:'error',
        onload(response) {
          if (!ctx.current() || ctx.signal.aborted) return abort();
          if (response.status < 200 || response.status >= 300) {
            const detail = {400:'请核对模型和请求格式',401:'请检查密钥',403:'访问被拒绝',404:'请核对接口路径或模型名称',
              429:'请求过于频繁或余额不足'}[response.status] || '接口未返回成功状态';
            return done(Object.assign(Error(`HTTP ${response.status}，${detail}`),{status:response.status}));
          }
          if (options.responseType === 'arraybuffer') return done(null,response);
          try { done(null,JSON.parse(response.responseText)); }
          catch { done(Error('接口没有返回有效的 JSON 数据')); }
        },
        onerror:()=>done(Error('网络请求失败，请检查接口地址及脚本管理器授权')),
        onabort:()=>done(ctx.signal.aborted ? cancelled() : Error('接口请求被取消')), ontimeout:timeout
      });
    } catch { done(Error('无法发出请求，请检查脚本管理器权限')); }
  });
}
async function fetchImageAsDataUrl(src,ctx) {
  try {
    const url = resolveImageUrl(src);
    if (/^data:image\/(png|jpg|jpeg|webp|gif);base64,/i.test(url)) return url.length <= IMAGE_MAX_BYTES * 1.34 ? url : '';
    const addr = new URL(url);
    if (addr.protocol !== 'https:' || addr.username || addr.password ||
        !(addr.hostname === location.hostname || /(^|\.)(chaoxing\.com|zhihuishu\.com|ananas\.chaoxing\.com|chaoxing\.cn|chaoxing\.net|aichaoxing\.com|zhihuishu\.com\.cn)$/i.test(addr.hostname))) return '';
    const reply = await request({method:'GET',url,responseType:'arraybuffer',timeout:8000},ctx);
    const bytes = reply.response;
    if (!bytes?.byteLength || bytes.byteLength > IMAGE_MAX_BYTES) return '';
    const mime = guessImageMime(url,reply.responseHeaders);
    if (!/^image\/(png|jpeg|webp|gif)$/i.test(mime)) return '';
    return `data:${mime};base64,${arrayBufferToBase64(bytes)}`;
  } catch (e) {
    if (isAbort(e)) throw e;
    return '';
  }
}
const modelHeaders = c => ({'Content-Type':'application/json',Authorization:'Bearer '+c.apiKey});
async function listModels(c,ctx) {
  const base = endpoint(c.baseUrl);
  const urls = [base+'/models'];
  if (!/\/v1$/i.test(base)) urls.push(base+'/v1/models');
  for (const url of urls) {
    try {
      const data = await request({method:'GET',url,headers:modelHeaders(c),timeout:15000},ctx);
      const items = data?.data ?? data?.models;
      const models = Array.isArray(items) ? items.map(i=>i?.id||i?.name||i?.model||i).filter(i=>typeof i==='string' && i.length<=160) : [];
      if (!models.length) throw Error('未返回模型列表，可手动填写模型名称');
      return [...new Set(models)].sort();
    } catch (e) { if (e.status !== 404 || url === urls.at(-1)) throw e; }
  }
}
async function chat(c,messages,ctx,retry=true) {
  const data = {model:c.model,temperature:c.temperature,stream:false,messages};
  if (c.maxTokens > 0) data.max_tokens = c.maxTokens;
  const options = {method:'POST',url:buildLlmChatUrl(endpoint(c.baseUrl)),headers:modelHeaders(c),
    data:JSON.stringify(data),timeout:c.timeout*1000};
  let result;
  try { result = await request(options,ctx); }
  catch (error) {
    if (!retry || !(error.status === 429 || error.status >= 500)) throw error;
    log('接口暂时繁忙，3 秒后重试一次','warn');
    await wait(3000,ctx);
    result = await request(options,ctx);
  }
  const choice = result?.choices?.[0];
  const content = choice?.message?.content ?? choice?.text;
  if (choice?.finish_reason === 'length') throw Error('模型输出被截断，请调大输出上限或设为 0');
  if (typeof content !== 'string' || !content.trim()) throw Error('模型没有返回最终答案');
  return content.trim();
}
async function fromModel(q,ctx) {
  const built = buildLlmMessages(q);
  let messages = built.messages;
  let attached = 0;
  if (config.vision && built.images.length) ({messages,attached} = await buildVisionMessages(built,ctx));
  let content;
  try { content = await chat(config,messages,ctx); }
  catch (err) {
    if (!attached || ![400,415,422].includes(err.status)) throw err;
    log('接口未接受带图请求，本题改用文字并标为待复核','warn');
    attached = 0;
    content = await chat(config,built.messages,ctx,false);
  }
  const parsed = parseLlmAnswerJson(content);
  if (!parsed || parsed.unsure) throw Error('模型未给出明确答案，请人工核对');
  let answers;
  if (isChoiceQuestionType(q.type)) {
    if (parsed.answers.some(value=>/^[a-z]$/i.test(value) && value.toUpperCase().charCodeAt(0)-65 >= q.optionsText.length))
      throw Error('答案包含不存在的选项');
    const indexes = resolveChoiceIndexesFromParsed(q,parsed);
    if (!indexes.length || (q.type==='0' && indexes.length!==1)) throw Error('答案与选项不匹配');
    if (q.type==='0' && parsed.choice > 0 && parsed.choice !== indexes[0]+1) throw Error('选项字母和序号不一致');
    answers = indexes.map(index=>formatChoiceOption(index,q.optionsText[index]));
  } else answers = toLlmAnswerValues(q,parsed);
  if (!answers?.length) throw Error('未识别出可用答案');
  const confidence = attached < built.images.length ? 'low' : parsed.confidence;
  const reason = content.includes('{') ? content.slice(0,content.indexOf('{')).replace(/```\w*/g,'').trim().slice(0,800) : '';
  return {answers,confidence,source:'大模型',reason:scrub(reason)};
}
async function fromBank(q,ctx) {
  const headers = {'Content-Type':'application/json'};
  if (config.token) headers['X-Consumer-Token'] = config.token;
  const data = JSON.stringify({stem:q.title,options:q.optionsText,type:q.workType==='zhs' ? LLM_QUESTION_TYPE_LABELS[q.type] : q.type});
  const result = await request({method:'POST',url:endpoint(config.bankUrl,false)+EXACT_SEARCH_PATH,headers,data,timeout:15000},ctx);
  const values = getAnswerValues(parseExactResponse(result),q);
  const answers = values?.map(v=>String(v??'').trim()).filter(Boolean);
  if (!answers?.length) throw Error('自备题库未命中或返回格式不符');
  return {answers,confidence:'tiku',source:'自备题库',reason:''};
}
async function lookup(q,ctx) {
  const order = sources();
  if (!order.length) throw Error('请先配置答题来源');
  const errors = [];
  for (const source of order) {
    check(ctx);
    try { return await (source==='model' ? fromModel(q,ctx) : fromBank(q,ctx)); }
    catch (err) {
      if (isAbort(err)) throw err;
      errors.push(err.message);
      if (errors.length < order.length) log(`${err.message}，尝试备用来源`,'warn');
    }
  }
  throw Error(errors.join(' / '));
}

// answers
const patterns = {
  chapter:['.TiMu','.fontLabel','[class*="before-after"]','.fl.after'],
  work:['.questionLi','h3','.answerBg','.answer_p'],
  zhs:['.examPaper_subject','.subject_describe div,.smallStem_describe p,.subject_describe','.label','.node_detail']
};
function parseQuestions(doc,kind) {
  if (doc.querySelector('.font-cxsecret')) {
    const stats = restoreFonts(doc);
    if (!stats.ok || stats.unresolved) throw Error('部分题目文字无法识别，已停止本页请求，请人工核对');
  }
  const [itemSel,titleSel,optionSel,labelSel] = patterns[kind] || patterns.work;
  const reader = new QuestionReader();
  const context = pickCourseContext(doc) || state.course;
  return [...doc.querySelectorAll(itemSel)].map(element=>{
    const heading = element.querySelector(titleSel);
    const readTitle = () => stripQuestionTypeLabel(extractRawTextFromElement(heading?.shadowRoot || heading).trim()).trim();
    const title = readTitle();
    const options = [...element.querySelectorAll(optionSel)];
    const readOptions = () => options.map(node => {
      const label = node.querySelector(labelSel) || node;
      return stripOptionLabel(extractRawTextFromElement(label.shadowRoot || label)).trim();
    });
    const text = readOptions();
    const type = reader.inferQuestionTypeByStructure(element,options,text);
    const optionsText = type==='3' ? text.map((s,i)=>extractJudgementToken(options[i],s) || s) : text;
    return {element,options,title,optionsText,type,typeSource:reader.typeSource,context,baseUrl:doc.baseURI,workType:kind,
      same:()=>element.isConnected && heading?.isConnected && readTitle()===title &&
        options.every(e=>e.isConnected) && readOptions().every((s,i)=>s===text[i])};
  });
}
function selectionIndexes(q,answers) {
  const indices = new Set();
  for (const answer of answers) {
    let matched = [];
    if (q.type==='3') {
      const token = normalizeJudgementAnswerStrict(answer);
      if (token) matched = q.optionsText.map((v,i)=>normalizeJudgementAnswerStrict(v)===token ? i : -1).filter(i=>i!==-1);
    }
    if (!matched.length) {
      const label = toAsciiOptionLetters(answer).match(/^\s*([A-Za-z])\s*(?:[.．、:：\]）)]|$)/);
      if (label) matched = [label[1].toUpperCase().charCodeAt(0)-65];
      else {
        const exact = findExactOptionIndex(q.optionsText,answer);
        matched = exact !== null ? [exact] : resolveChoiceOptionIndexes(q.optionsText,answer);
      }
    }
    if (!matched.length || matched.some(i=>!q.options[i])) throw Error('页面选项与答案不匹配');
    matched.forEach(i=>indices.add(i));
  }
  if (!indices.size || (q.type!=='1' && indices.size!==1)) throw Error('选项数量不匹配');
  return indices;
}
function assertQuestion(q,ctx) {
  check(ctx);
  if (!q.same()) throw Error('题目在请求期间已变化，结果未写入');
}
async function fill(q,answers,ctx) {
  assertQuestion(q,ctx);
  if (['0','1','3'].includes(q.type)) {
    const indices = selectionIndexes(q,answers);
    const conflict = () => q.options.some((node,i)=>!indices.has(i) && optionSelectionState(node)==='selected');
    if (conflict()) throw Error('与页面原有选择冲突，已保留原选项');
    for (const i of indices) {
      assertQuestion(q,ctx);
      const item = q.options[i];
      if (optionSelectionState(item)==='selected') continue;
      const target = item.querySelector('label') || item.querySelector('input[type=radio], input[type=checkbox]') ||
        (q.type==='3' && item.querySelector('span[data]')) || item;
      target.click();
    }
    await wait(180,ctx);
    assertQuestion(q,ctx);
    if (conflict() || [...indices].some(i=>optionSelectionState(q.options[i])!=='selected'))
      throw Error('无法确认页面选中状态，请核对');
    return ()=>!conflict() && [...indices].every(i=>optionSelectionState(q.options[i])==='selected');
  }
  const fields = [...q.element.querySelectorAll('textarea, input:not([type]), input[type=text], input[type=number], [contenteditable=true]')]
    .filter(el=>!el.disabled && !el.readOnly && !el.hidden);
  if (!fields.length || fields.length !== answers.length) throw Error('答案数量和输入框不一致');
  const docWin = q.element.ownerDocument===document ? pageWindow : q.element.ownerDocument.defaultView;
  const editors = fields.map(el=> el.name && docWin?.UE?.getEditor ? docWin.UE.getEditor(el.name) : null);
  const previous = fields.map((el,i)=>String(editors[i]?.getContentTxt?.() ?? el.value ?? el.textContent ?? '').trim());
  if (previous.some((v,i)=>v && v!==answers[i])) throw Error('已保留现有文字，请手动核对');
  fields.forEach((el,i)=>{
    assertQuestion(q,ctx);
    if (previous[i]) return;
    if (editors[i]) {
      const div = document.createElement('div');
      div.textContent = answers[i];
      editors[i].setContent(div.innerHTML.replace(/\n/g,'<br>'));
    } else {
      if ('value' in el) el.value = answers[i];
      else el.textContent = answers[i];
      for (const type of ['input','change']) el.dispatchEvent(new Event(type,{bubbles:true}));
    }
  });
  await wait(100,ctx);
  assertQuestion(q,ctx);
  const matches = ()=>fields.every((el,i)=>el.isConnected && String(editors[i]?.getContentTxt?.() ?? el.value ?? el.textContent ?? '').trim()===answers[i]);
  if (!matches()) throw Error('没有确认到完整的输入内容');
  return matches;
}
function createRow(q) {
  const row = {no:state.questions.length+1, title:scrub(q.title).slice(0,3000),type:LLM_QUESTION_TYPE_LABELS[q.type] || '其他',
    options:q.optionsText.map(v=>scrub(v).slice(0,1000)), status:'pending', answers:[], reason:'', note:'',
    target:typeof WeakRef==='function' ? new WeakRef(q.element) : null};
  state.questions.push(row);
  paint('questions');
  return row;
}
function flag(row,message) {
  row.note = scrub(message);
  row.status = 'review';
  log(`第 ${row.no} 题 · ${row.note}`,'warn');
  paint('questions');
}
async function answerQuestion(q,row,ctx) {
  row.status = 'asking';
  paint('questions');
  try {
    if (!q.title || q.type==='8' || (isChoiceQuestionType(q.type) && !q.options.length)) throw Error('题目内容不完整或题型不支持');
    await wait(delayMs(),ctx);
    assertQuestion(q,ctx);
    const answer = await lookup(q,ctx);
    assertQuestion(q,ctx);
    row.answers = answer.answers.map(scrub);
    row.source = answer.source;
    row.confidence = answer.confidence;
    row.reason = answer.reason;
    if (!config.fill) return flag(row,'仅供参考，未写入页面');
    if (answer.confidence==='low') return flag(row,'把握较低，未写入页面');
    if (q.typeSource==='弱推断') return flag(row,'题型不明确，请手动选择');
    q.verify=await fill(q,answer.answers,ctx);
    row.filled = true;
    if (answer.confidence==='medium') return flag(row,'已填写，模型把握为中，请复核');
    row.status = 'ok';
    log(`第 ${row.no} 题已填写 · ${answer.source}`,'ok');
  } catch (err) {
    if (isAbort(err)) {
      if (row.status==='asking') { row.status='review'; row.note='任务已中断，未确认填写结果'; }
      throw err;
    }
    flag(row,err.message);
  } finally { paint('questions'); }
}
async function answerPage(doc,kind,ctx) {
  check(ctx);
  const selector = (patterns[kind] || patterns.work)[0];
  if (!doc.querySelector(selector)) await watchFor(doc,()=>doc.querySelector(selector),ctx,12000,'未找到可识别的题目');
  check(ctx);
  const list = parseQuestions(doc,kind);
  if (!list.length) throw Error('未找到可识别的题目');
  const rows = list.map(createRow);
  const standalone = kind!=='chapter';
  if (standalone) { state.total = list.length; state.done = 0; state.unit='题'; }
  log(`识别到 ${list.length} 道题`);
  if (!sources().length) {
    rows.forEach(r=>{ r.status='review'; r.note='请先在设置中配置答题来源'; });
    paint('questions');
    throw Error('已列出题目。请配置模型或题库后重新开始');
  }
  for (const [i,q] of list.entries()) {
    check(ctx);
    status('进行中',`正在处理第 ${i+1} / ${list.length} 题`);
    await answerQuestion(q,rows[i],ctx);
    check(ctx);
    if (standalone) state.done = i+1;
    paint();
  }
  const filled = rows.filter(r=>r.filled).length;
  const confident = rows.filter(r=>r.status==='ok').length;
  log(`共 ${list.length} 题，已填 ${filled} 题，待复核 ${list.length-confident} 题`,confident===list.length?'ok':'warn');
  const stable = () => list.length === doc.querySelectorAll(selector).length && list.every(q=>q.same() && (!q.verify || q.verify()));
  if (!stable()) throw Error('页面内容已改变，请重新核对题目');
  if (kind==='chapter' && config.fill) {
    const win = doc.defaultView;
    const submit = config.autoSubmit && filled===list.length && confident*100/list.length >= config.threshold;
    if (submit && typeof win.btnBlueSubmit==='function' && typeof win.submitCheckTimes==='function') {
      status('待提交','即将提交本节作业，可按停止取消');
      await wait(Math.max(3000,delayMs()),ctx);
      if (!stable()) throw Error('题目有变动，已取消提交');
      await win.btnBlueSubmit();
      await wait(800,ctx);
      if (!stable()) throw Error('页面有变动，请核对提交结果');
      await win.submitCheckTimes();
      check(ctx);
      log('已发出提交操作，结果请以课程页面为准','warn');
      return true;
    }
    if (filled && typeof win.noSubmit==='function') {
      await win.noSubmit();
      check(ctx);
      log('已请求暂存，请在课程页面核对','info');
    } else log('未自动提交，请在页面核对并保存','warn');
    return false;
  }
  const advance = (kind==='exam' && config.examNext) || (kind==='zhs' && config.zhsNext);
  if (advance && confident===list.length) {
    await wait(delayMs(),ctx);
    if (!stable()) return false;
    const buttons = [...doc.querySelectorAll(kind==='exam'?'.nextDiv a':'.switch-btn-box > button')];
    const next = buttons.find(b=>!b.disabled && b.getClientRects().length && /^(下一步|下一题)$/.test(b.textContent.trim()));
    if (next) next.click();
    else log('没有找到下一题按钮，请手动切换','warn');
  }
  return confident===list.length;
}

// media
function applyMediaSettings(el) {
  if (!el) return;
  el.muted = config.muted;
  try { el.playbackRate = config.rate; }
  catch { log('播放器不支持这个速度，请在播放器里调整','warn'); }
}
function watchVideoQuiz(doc,ctx) {
  let busy = false, timer;
  const seen = new WeakMap();
  const scan = async () => {
    if (busy || ctx.signal.aborted || !ctx.current()) return;
    const quiz = readVideoQuiz(doc);
    if (!quiz || !quiz.root.getClientRects().length) return;
    const signature = JSON.stringify([quiz.title, ...quiz.optionsText]);
    if (seen.get(quiz.root)===signature) return;
    seen.set(quiz.root,signature);
    busy = true;
    const q = {...quiz,element:quiz.root,options:quiz.optionElements,baseUrl:doc.baseURI,workType:'video',
      context:state.course,same:()=>{
        const next = readVideoQuiz(doc);
        return next?.root===quiz.root && quiz.root.getClientRects().length && quiz.optionElements.every(el=>el.isConnected) &&
          JSON.stringify([next.title,...next.optionsText])===signature;
      }};
    const row = createRow(q);
    try {
      await answerQuestion(q,row,ctx);
      if (row.status!=='ok') return;
      assertQuestion(q,ctx);
      if (!q.verify?.()) return flag(row,'选项已变化，请在播放器核对');
      const submit = quiz.root.querySelector('a.ans-videoquiz-submit') || doc.querySelector('#videoquiz-submit');
      if (!submit) return flag(row,'请在播放器内确认答案');
      submit.click();
      await wait(1000,ctx);
      if (quiz.root.isConnected && readVideoQuiz(doc)?.title===q.title)
        (quiz.root.querySelector('a.ans-videoquiz-continue') || doc.querySelector('#videoquiz-continue'))?.click();
    } catch (err) { if (!isAbort(err)) flag(row,err.message); }
    finally { busy=false; if (ctx.current()) schedule(); }
  };
  function schedule() { clearTimeout(timer); timer=setTimeout(scan,180); }
  const observer = new MutationObserver(records=>{
    if (records.some(r=>r.target.closest?.('.tkTopic') || [...r.addedNodes].some(n=>n.nodeType===1 &&
        (n.matches('.tkTopic') || n.querySelector('.tkTopic'))))) schedule();
  });
  observer.observe(doc.body,{childList:true,subtree:true,attributes:true,attributeFilter:['class','style']});
  schedule();
  return ()=>{ clearTimeout(timer); observer.disconnect(); };
}
async function playMedia(frame,doc,kind,ctx) {
  const title = kind==='video' ? '视频' : '音频';
  const el = await watchFor(doc,()=>doc.querySelector(kind),ctx,15000,`未找到${title}播放器`);
  check(ctx);
  if (el.ended || frame.closest('.ans-job-finished')) return true;
  const local = new AbortController();
  const sub = {signal:local.signal,current:()=>ctx.current() && !local.signal.aborted};
  state.media = el;
  const endQuiz = kind==='video' && config.quiz && config.fill && sources().length ? watchVideoQuiz(doc,sub) : ()=>{};
  try {
    await new Promise((resolve,reject)=>{
      let finished = false;
      const finish = err=>{
        if (finished) return;
        finished=true;
        clearTimeout(playTimeout);
        ctx.signal.removeEventListener('abort',abort);
        for (const [event,fn] of Object.entries(events)) el.removeEventListener(event,fn);
        observer.disconnect();
        if (err) reject(err);
        else resolve();
      };
      const abort = ()=>{ finish(cancelled()); el.pause(); };
      const events = {
        ended:()=>finish(),
        error:()=>finish(Error(`${title}加载失败，请检查播放器`)),
        playing:()=>{ clearTimeout(playTimeout); status('播放中',title+'正在播放'); },
        pause:()=>{ if (!el.ended) status('已暂停','在播放器中继续，或停止本次任务'); }
      };
      const observer = new MutationObserver(()=>{
        if (!ctx.current() || !el.isConnected) abort();
        else if (frame.closest('.ans-job-finished')) {finish(); if (!el.ended) el.pause();}
      });
      for (let n=frame;n && n.tagName!=='BODY';n=n.parentElement)
        observer.observe(n,{attributes:true,attributeFilter:['class']});
      observer.observe(doc.body,{subtree:true,childList:true});
      const playTimeout = setTimeout(()=>{ if (el.paused) status('等待播放','请在课程播放器中点击播放'); },7000);
      ctx.signal.addEventListener('abort',abort,{once:true});
      for (const [event,fn] of Object.entries(events)) el.addEventListener(event,fn);
      applyMediaSettings(el);
      status('加载中','正在打开'+title);
      Promise.resolve(el.play()).catch(err=>{
        if (finished) return;
        if (err.name==='NotAllowedError') status('等待播放','浏览器限制自动播放，请点击播放器');
        else finish(Error('播放失败，请手动检查播放器'));
      });
    });
    check(ctx);
    log(title+'播放已结束','ok');
    return true;
  } finally {
    local.abort();
    endQuiz();
    if (state.media===el) state.media = null;
  }
}
async function readDocument(doc,kind,ctx) {
  check(ctx);
  if (kind==='innerbook') {
    const win = doc.defaultView;
    if (typeof pageWindow.onchangepage!=='function' || typeof win.getFrameAttr!=='function')
      throw Error('请打开电子书手动阅读');
    pageWindow.onchangepage(win.getFrameAttr('end'));
  } else {
    const viewer = doc.querySelector('#panView')?.contentDocument || doc;
    const scroll = ()=>viewer.defaultView?.scrollTo({top:viewer.scrollingElement?.scrollHeight || 0,behavior:'smooth'});
    scroll();
    await wait(Math.max(5000,delayMs()),ctx);
    scroll();
  }
  log('已翻至文档末尾，完成状态以课程页为准');
  return true;
}

// tasks
/* 仅在等待对应节点时观察 DOM，超时、停止或命中都会清理。 */
function watchFor(doc,get,ctx,ms,message) {
  check(ctx);
  const result = get();
  if (result) return Promise.resolve(result);
  return new Promise((resolve,reject)=>{
    const observer = new MutationObserver(scan);
    const timer = setTimeout(()=>finish(null,Error(message)),ms);
    function abort(){ finish(null,cancelled()); }
    function finish(value,error) {
      observer.disconnect();
      clearTimeout(timer);
      ctx.signal.removeEventListener('abort',abort);
      doc.removeEventListener('load',scan,true);
      if (error) reject(error); else resolve(value);
    }
    function scan() {
      if (!ctx.current()) return abort();
      const found=get();
      if (found) finish(found);
    }
    ctx.signal.addEventListener('abort',abort,{once:true});
    doc.addEventListener('load',scan,true);
    observer.observe(doc,{childList:true,subtree:true,attributes:true,attributeFilter:['src']});
    scan();
  });
}
const jobType = iframe => {
  const url = iframe.getAttribute('src') || '';
  if (/^javascript:/i.test(url)) return '';
  if (/\/api\/work(?:[/?#]|$)/i.test(url)) return 'chapter';
  const hit = url.match(/\/modules\/(audio|video|pptx?|docx?|pdf|innerbook)(?:[/?#]|$)/i);
  return hit?.[1].toLowerCase() || '';
};
function chapterRoot() {
  return document.querySelector('iframe#iframe,iframe[src*="knowledge/cards"],iframe[src*="studentstudyAjax"]') ||
    [...document.querySelectorAll('iframe')].find(f=>!jobType(f) &&
      f.contentDocument?.querySelector('iframe[src*="/modules/"],iframe[src*="/api/work"]'));
}
function collectJobs(doc,depth=0,list=[]) {
  for (const frame of doc.querySelectorAll('iframe')) {
    const kind = jobType(frame);
    if (kind) {
      if (kind==='chapter' || frame.parentElement?.querySelector('.ans-job-icon') || frame.closest('.ans-attach-ct,.ans-job-finished'))
        list.push({frame,kind});
    } else if (depth<4 && frame.contentDocument) collectJobs(frame.contentDocument,depth+1,list);
  }
  return list;
}
async function frameReady(frame,ctx) {
  const doc = await watchFor(frame.ownerDocument,()=>{
    const target = frame.contentDocument;
    return target?.body && target.readyState!=='loading' && target.URL!=='about:blank' && target;
  },ctx,18000,'任务框架加载超时或不可访问，请检查课程页面');
  check(ctx);
  return doc;
}
async function runChapter(ctx) {
  status('识别中','正在读取章节任务');
  const host = await watchFor(document,()=>chapterRoot() || (collectJobs(document).length ? document : null),ctx,12000,
    '没有找到学习框架，请先打开具体章节');
  const doc = host===document ? document : await frameReady(host,ctx);
  const rootCurrent = () => ctx.current() && (host===document || (host.isConnected && host.contentDocument===doc));
  const active = {signal:ctx.signal,current:rootCurrent};
  const available = ()=>collectJobs(doc).length>0;
  await watchFor(doc,available,active,10000,'未找到可处理的任务点，请检查章节或重新扫描');
  await wait(350,active);
  const jobs = collectJobs(doc).filter(j=>!config.onlyQuestions || j.kind==='chapter');
  if (!jobs.length) throw Error('本章没有匹配的作业，可关闭「只处理题目」后重试');
  state.total = jobs.length;
  state.unit = '任务点';
  log(`已识别 ${jobs.length} 个任务点`,'ok');
  let complete = true;
  for (const {frame,kind} of jobs) {
    check(active);
    if (!frame.isConnected) throw Error('章节结构已变化，请重新扫描');
    if (frame.closest('.ans-job-finished')) {
      state.done++;
      log('跳过已完成的任务点');
      paint();
      continue;
    }
    const child = await frameReady(frame,active);
    const src = frame.src;
    const sub = {signal:ctx.signal,current:()=>rootCurrent() && frame.isConnected && frame.src===src && frame.contentDocument===child};
    check(sub);
    let ok;
    if (kind==='chapter') {
      status('识别中','正在读取章节作业');
      if (!child.querySelector('.TiMu') && /已完成|待批阅/.test(child.body.textContent)) ok=true;
      else ok=await answerPage(child,kind,sub);
    } else if (['video','audio'].includes(kind)) ok=await playMedia(frame,child,kind,sub);
    else { status('进行中','正在读取文档'); ok=await readDocument(child,kind,sub); }
    check(active);
    if (!ok) complete=false;
    state.done++;
    paint();
  }
  if (complete && config.autoNext && !config.onlyQuestions && !state.questions.some(q=>q.status==='review')) {
    const next = [...document.querySelectorAll('.nextChapter, #prevNextFocusNext')].find(el=>el.getClientRects().length);
    if (!next || !next.getClientRects().length || next.matches(':disabled,[aria-disabled=true]')) {
      log('没有可用的下一章节入口');
      return;
    }
    status('待切换','即将前往下一章节，点击停止可取消');
    await wait(delayMs(),active);
    const now = collectJobs(doc);
    if (now.length!==jobs.length || now.some((j,i)=>j.frame!==jobs[i].frame)) throw Error('任务点发生变化，请重新扫描');
    state.followNext=Date.now()+15000;
    next.click();
    log('已点击下一章节，请核对页面状态');
  }
}
function stop(message='已停止本次任务') {
  state.followNext=false;
  if (!state.run) return;
  const run = state.run;
  state.run=null;
  run.abort();
  state.busy=false;
  state.media=null;
  for (const row of state.questions) if (['asking','pending'].includes(row.status)) {
    row.status='review'; row.note='任务已停止';
  }
  status('已停止',message);
  log(message,'warn');
  paint('questions');
}
async function start() {
  if (state.busy || state.kind==='catalog' || !state.kind) return;
  const run = new AbortController();
  state.run=run;
  state.busy=true;
  state.followNext=false;
  state.questions=[];
  state.done=0; state.total=0; state.page=0; state.issue=false;
  state.unit = state.kind==='chapter' ? '任务点' : '题';
  state.course=pickCourseContext(document);
  const href=location.href;
  const ctx={signal:run.signal,current:()=>!run.signal.aborted && state.run===run && location.href===href};
  log('开始处理'+kinds[state.kind]);
  status('识别中','正在读取页面');
  paint('questions');
  try {
    if (state.kind==='chapter') await runChapter(ctx);
    else await answerPage(document,state.kind,ctx);
    check(ctx);
    const pending = state.questions.filter(r=>r.status==='review').length;
    if (pending) status('待复核',`还有 ${pending} 道题需要确认`);
    else status('已结束','本轮处理结束，请核对课程页面');
  } catch (err) {
    if (state.run!==run) return;
    if (isAbort(err)) return stop('页面已切换，本次任务已停止');
    state.issue=true;
    for (const row of state.questions) if (['asking','pending'].includes(row.status)) {
      row.status='review'; row.note='未完成，请核对';
    }
    status('需处理',scrub(err.message));
    log(err.message,'error');
  } finally {
    if (state.run===run) {
      run.abort();
      state.run=null;
      state.busy=false;
      paint('questions');
    }
  }
}
const PANEL_HTML = "<div id=\"panel\" role=\"region\" aria-label=\"学习助手\">\n  <header id=\"handle\">\n    <span class=\"brand\" aria-hidden=\"true\"><svg viewBox=\"0 0 32 32\" fill=\"none\">\n      <path d=\"M5 8.2C9 7.8 12 9 15.1 11.3V25C12 22.8 9 21.6 5 22V8.2Z\" fill=\"white\"/>\n      <path d=\"M17 11.3C20 9 23 7.8 27 8.2V22C23 21.6 20 22.8 17 25Z\" fill=\"#a8f4d8\"/>\n      <path d=\"M14 5.8L16 3.8 18 5.8 16 7.8Z\" fill=\"white\"/></svg></span>\n    <b id=\"name\">学习助手</b><span id=\"platform\"></span><span id=\"miniState\"></span>\n    <div class=\"spacer\"></div>\n    <button class=\"icon\" id=\"theme\" title=\"切换主题\" aria-label=\"切换主题\"></button>\n    <button class=\"icon\" id=\"fold\" title=\"收起面板 · Alt + L\" aria-label=\"收起面板\"></button>\n  </header>\n  <div id=\"body\">\n    <nav aria-label=\"面板导航\">\n      <button data-tab=\"home\">{{home}}概览</button>\n      <button data-tab=\"questions\">{{list}}题目<i id=\"badge\" hidden></i></button>\n      <button data-tab=\"settings\">{{tune}}设置</button>\n      <button data-tab=\"help\">{{help}}帮助</button>\n    </nav>\n    <main id=\"scroll\">\n      <section id=\"home\">\n        <div class=\"hero\">\n          <svg class=\"waves\" viewBox=\"0 0 370 168\" preserveAspectRatio=\"none\" aria-hidden=\"true\">{{waves}}</svg>\n          <div class=\"row\"><span id=\"scene\"></span><span id=\"status\" role=\"status\"></span></div>\n          <h2 id=\"course\"></h2>\n          <div class=\"row meter\"><span><strong id=\"count\">0</strong><span id=\"total\"></span></span><b id=\"percent\"></b></div>\n          <div id=\"track\" role=\"progressbar\" aria-label=\"本轮处理进度\" aria-valuemin=\"0\" aria-valuemax=\"100\"><div id=\"bar\"></div></div>\n          <div class=\"row action\"><span id=\"detail\"></span><button id=\"run\"></button></div>\n        </div>\n        <div id=\"shortcuts\" class=\"surface\">\n          <div id=\"speedLine\" class=\"row\"><b>播放速度</b><div id=\"speeds\" class=\"segment\" aria-label=\"播放速度\">\n            <button data-rate=\"1\">1×</button><button data-rate=\"1.25\">1.25×</button><button data-rate=\"1.5\">1.5×</button><button data-rate=\"1.75\">1.75×</button><button data-rate=\"2\">2×</button>\n          </div></div>\n          <div id=\"mediaQuick\" class=\"row\">\n            <label>静音播放<input class=\"switch\" type=\"checkbox\" data-quick=\"muted\"></label>\n            <label>自动下一章<input class=\"switch\" type=\"checkbox\" data-quick=\"autoNext\"></label>\n          </div>\n          <div id=\"workQuick\" class=\"row\" hidden>\n            <label>填写到页面<input class=\"switch\" type=\"checkbox\" data-quick=\"fill\"></label>\n            <button data-link=\"questions\" class=\"link\">查看题目 {{right}}</button>\n          </div>\n        </div>\n        <div id=\"activity\">\n          <div class=\"row tools\"><h3>运行记录</h3><div class=\"spacer\"></div>\n            <button id=\"filterLogs\" aria-pressed=\"false\">仅异常</button>\n            <button id=\"saveLog\" class=\"icon\" aria-label=\"导出记录\" title=\"导出本页记录\">{{download}}</button>\n            <button id=\"clearLog\" class=\"icon\" aria-label=\"清空记录\" title=\"清空记录\">{{clear}}</button>\n          </div>\n          <div id=\"logs\" tabindex=\"0\" aria-label=\"最近的记录\"></div>\n        </div>\n      </section>\n      <section id=\"questions\" hidden>\n        <div class=\"row tools\"><h3 id=\"qTitle\">本页题目</h3><button id=\"saveQuestions\" class=\"link\">{{download}}导出复习笔记</button></div>\n        <div class=\"row search\"><input id=\"search\" type=\"search\" aria-label=\"搜索题目\" placeholder=\"搜索题干、答案或解析\">\n          <select id=\"filter\" aria-label=\"题目筛选\"><option value=\"all\">全部题目</option><option value=\"review\">待复核</option><option value=\"ok\">已填写</option><option value=\"star\">已标记</option></select>\n        </div>\n        <div id=\"qList\"></div>\n        <div class=\"row\" id=\"paging\"><button id=\"prev\">上一页</button><span id=\"pageText\"></span><button id=\"next\">下一页</button></div>\n      </section>\n      <section id=\"settings\" hidden>\n        <form id=\"form\" autocomplete=\"off\">\n          <details open id=\"modelBox\"><summary>答题来源</summary>\n            <label class=\"wide\">查询顺序<select name=\"strategy\">\n              <option value=\"llm_first\">大模型优先，可用时回退到题库</option>\n              <option value=\"llm_only\">只用大模型</option>\n              <option value=\"tiku_first\">题库优先，可用时回退到大模型</option>\n              <option value=\"tiku_only\">只用题库</option>\n            </select></label>\n            <div id=\"modelFields\">\n              <label class=\"wide\">模型接口地址<input type=\"url\" name=\"baseUrl\" placeholder=\"https://api.deepseek.com/v1\" spellcheck=\"false\"></label>\n              <label class=\"wide\">API 密钥<input name=\"apiKey\" type=\"password\" autocomplete=\"new-password\" placeholder=\"填写模型服务的密钥\"></label>\n              <label class=\"wide\">模型名称<input type=\"text\" name=\"model\" list=\"modelList\" placeholder=\"手动输入或获取列表\" spellcheck=\"false\"></label>\n              <datalist id=\"modelList\"></datalist>\n              <div class=\"row buttons\"><button type=\"button\" id=\"models\">{{list}}获取模型</button><button type=\"button\" id=\"test\">{{pulse}}测试连接</button></div>\n              <p id=\"testResult\" role=\"status\">测试会向所填接口发送一句“你好”，可能产生费用。</p>\n            </div>\n            <div id=\"bankFields\">\n              <label class=\"wide\">自备题库地址<input name=\"bankUrl\" type=\"url\" placeholder=\"可选，填写站点根地址\"></label>\n              <label class=\"wide\">题库密钥<input name=\"token\" type=\"password\" autocomplete=\"new-password\" placeholder=\"按题库要求填写\"></label>\n            </div>\n            <p>题干和选项会发送至所选服务，模型还会收到课程标题。只填写你信任的接口。更换地址需重新填写密钥。</p>\n          </details>\n          <details><summary>章节与播放</summary>\n            <label>进入章节自动开始<input name=\"autoStart\" class=\"switch\" type=\"checkbox\"></label>\n            <label>只处理题目<input name=\"onlyQuestions\" class=\"switch\" type=\"checkbox\"></label>\n            <label>静音播放<input name=\"muted\" class=\"switch\" type=\"checkbox\"></label>\n            <label>自动下一章<input name=\"autoNext\" class=\"switch\" type=\"checkbox\"></label>\n            <label>播放速度<select name=\"rate\"><option value=\"1\">1×</option><option value=\"1.25\">1.25×</option><option value=\"1.5\">1.5×</option><option value=\"1.75\">1.75×</option><option value=\"2\">2×</option></select></label>\n            <label>视频弹题自动填写并提交<input name=\"quiz\" class=\"switch\" type=\"checkbox\"></label>\n            <p>开启弹题提交后，只处理当前播放视频中高把握或题库命中的答案。播放速度以平台允许的范围为准。</p>\n          </details>\n          <details><summary>填写与提交</summary>\n            <label>填写到页面<input name=\"fill\" class=\"switch\" type=\"checkbox\"></label>\n            <label>章节作业自动提交<input name=\"autoSubmit\" class=\"switch\" type=\"checkbox\"></label>\n            <label>提交所需高把握占比（%）<input type=\"number\" name=\"threshold\" min=\"1\" max=\"100\" required></label>\n            <p>全部填妥且高把握或题库命中占比达标后才尝试提交。模型自评不代表正确率。若想逐题核对，请保持关闭。</p>\n            <label>超星考试自动下一题<input name=\"examNext\" class=\"switch\" type=\"checkbox\"></label>\n            <label>智慧树自动下一题<input name=\"zhsNext\" class=\"switch\" type=\"checkbox\"></label>\n            <label>答题间隔下限（秒）<input type=\"number\" name=\"low\" min=\"1\" max=\"120\" step=\"0.1\" required></label>\n            <label>答题间隔上限（秒）<input type=\"number\" name=\"high\" min=\"1\" max=\"120\" step=\"0.1\" required></label>\n            <label>选项文本相似度下限（%）<input type=\"number\" name=\"similarity\" min=\"1\" max=\"100\" required></label>\n          </details>\n          <details><summary>模型参数与图片</summary>\n            <label>发送题目图片<input name=\"vision\" class=\"switch\" type=\"checkbox\"></label>\n            <p>仅向模型附带能读取的课程图片，最多 6 张。图片不完整时请复核。</p>\n            <label>温度<input type=\"number\" name=\"temperature\" min=\"0\" max=\"2\" step=\"0.1\" required></label>\n            <label>超时时间（秒）<input type=\"number\" name=\"timeout\" min=\"5\" max=\"300\" required></label>\n            <label>输出上限（0 跟随接口）<input type=\"number\" name=\"maxTokens\" min=\"0\" max=\"131072\" required></label>\n          </details>\n          <details><summary>配置管理</summary>\n            <div class=\"row buttons\"><button type=\"button\" id=\"exportConfig\">导出偏好</button><button type=\"button\" id=\"importConfig\">导入偏好</button></div>\n            <input type=\"file\" accept=\".json\" id=\"file\" hidden>\n            <p>不导出接口、密钥和自动提交等开关。导入后先预览，点击保存才会生效。</p>\n            <button type=\"button\" id=\"forget\" class=\"link\">清空新版保存的两项密钥</button>\n          </details>\n          <div class=\"row sticky\"><button id=\"reset\" type=\"button\">撤销修改</button><button class=\"primary\" id=\"save\" type=\"submit\">{{check}}保存设置</button></div>\n        </form>\n      </section>\n      <section id=\"help\" hidden>\n        <h3>学习助手 <small>本地增强版 1.0.0</small></h3>\n        <article class=\"surface\">\n          <h4>01　开始学习</h4><p>进入具体章节后点击“开始学习”。播放器受限制时，手动点一次播放。可以直接在播放器暂停。停止任务会取消本轮等待和请求，保留已填写的内容。</p>\n          <h4>02　接入答题服务</h4><p>在设置里填写兼容 Chat Completions 的模型服务，测试后保存。也可使用符合原版 exact 接口的自备题库。图片、弹题提交和章节提交需要分别开启。</p>\n          <h4>03　复核与导出</h4><p>题目页可筛选待复核、标记重点、定位原题。只想看参考答案时关闭“填写到页面”。记录仅在本页保留，切换前可导出笔记。</p>\n          <h4>04　面板快捷操作</h4><p>拖动标题栏调整位置。双击标题栏复位。Alt + L 收起或展开，Alt + Shift + L 复位。也可从脚本管理器菜单找回面板。</p>\n          <button class=\"link\" id=\"recenter\">恢复默认位置</button>\n          <button class=\"link\" id=\"modern\" hidden>尝试新版章节页面（会刷新本页）</button>\n        </article>\n        <details><summary>使用说明与原版协议</summary><p>请遵守课程要求，核对所有参考内容。关闭可能冲突的同类脚本。原作者 isMobile，本地改版保留原始许可。</p><header class=\"guide-header\"><div class=\"guide-heading-row\"><h2 class=\"guide-title\">使用协议</h2><span class=\"guide-tag\">共 6 项</span></div><p class=\"guide-subtitle\">使用前，请仔细阅读以下声明。</p></header><ol class=\"guide-list\"><li class=\"guide-card\"><div class=\"guide-card-heading\"><span class=\"guide-number\" aria-hidden=\"true\">01</span><h3 class=\"guide-card-title\">学习与研究用途</h3></div><p class=\"guide-copy\">本脚本仅供学习和研究目的使用，并应在24小时内删除。脚本的使用不应违反任何法律法规及学术道德标准。</p></li><li class=\"guide-card\"><div class=\"guide-card-heading\"><span class=\"guide-number\" aria-hidden=\"true\">02</span><h3 class=\"guide-card-title\">遵守法律法规</h3></div><p class=\"guide-copy\">用户在使用脚本时，必须遵守所有适用的法律法规。任何由于使用脚本而引起的违法行为或不当行为，其产生的一切后果由用户自行承担。</p></li><li class=\"guide-card\"><div class=\"guide-card-heading\"><span class=\"guide-number\" aria-hidden=\"true\">03</span><h3 class=\"guide-card-title\">自行评估使用风险</h3></div><p class=\"guide-copy\">开发者不对用户使用脚本所产生的任何直接或间接后果负责。用户应自行评估使用脚本的风险，并对任何可能的负面影响承担全责。</p></li><li class=\"guide-card\"><div class=\"guide-card-heading\"><span class=\"guide-number\" aria-hidden=\"true\">04</span><h3 class=\"guide-card-title\">声明目的</h3></div><p class=\"guide-copy\">本声明的目的在于提醒用户注意相关法律法规与风险，确保用户在明智、合法的前提下使用脚本。</p></li><li class=\"guide-card\"><div class=\"guide-card-heading\"><span class=\"guide-number\" aria-hidden=\"true\">05</span><h3 class=\"guide-card-title\">有疑问时停止使用</h3></div><p class=\"guide-copy\">如用户在使用脚本的过程中有任何疑问，建议立即停止使用，并删除所有相关文件。</p></li><li class=\"guide-card\"><div class=\"guide-card-heading\"><span class=\"guide-number\" aria-hidden=\"true\">06</span><h3 class=\"guide-card-title\">最终解释权</h3></div><p class=\"guide-copy\">本免责声明的最终解释权归脚本开发者所有。</p></li></ol></details>\n      </section>\n    </main>\n    <footer><button id=\"source\" data-link=\"settings\"></button><button id=\"review\" data-link=\"questions\"></button></footer>\n  </div>\n  <div id=\"toast\" role=\"status\" hidden></div>\n</div>";
const PANEL_CSS = ":host { all:initial;position:fixed!important;z-index:2147483646!important;display:block!important;inset:0 auto auto 0!important;isolation:isolate;direction:ltr;color-scheme:light; }\n* { box-sizing:border-box }\n[hidden] { display:none!important }\n#panel {\n  --bg:#f5f7f9;--card:#fff;--ink:#192a32;--sub:#5b6e79;--line:#e1e7eb;--soft:#ecf1f3;\n  --accent:#087565;--tint:#def4ed;--hot:#ac5412;--warn:#fff0da;--error:#c74042;\n  color:var(--ink);background:var(--bg);border:1px solid var(--line);\n  font:13px/1.55 \"Segoe UI\",\"Microsoft YaHei UI\",\"PingFang SC\",sans-serif;\n  text-align:left;letter-spacing:normal;width:min(398px,calc(100vw - 16px));position:relative;\n  display:flex;flex-direction:column;overflow:hidden;border-radius:19px;\n  box-shadow:0 16px 50px #18334326,0 2px 8px #102b3d12;\n  font-variant-numeric:tabular-nums;\n}\n#panel.dark {\n  color-scheme:dark;--bg:#141e25;--card:#1c2a32;--ink:#e9f2f5;--sub:#a7bac5;--line:#30434d;--soft:#283942;\n  --accent:#72e1c9;--tint:#1d413f;--hot:#ffc57f;--warn:#493727;--error:#ff9c9c;\n}\n#body {display:flex;flex-direction:column;min-height:0;height:min(554px,calc(100vh - 74px));height:min(554px,calc(100dvh - 74px))}\n#handle,nav,footer,.row,label,.buttons,button { display:flex;align-items:center;gap:8px }\n#handle,nav,footer {flex-shrink:0;background:var(--card)}\n#handle {height:56px;padding:0 14px 0 17px;gap:8px;touch-action:none;user-select:none;cursor:grab}\n#handle.drag {cursor:grabbing}\n#name {font-size:16px;letter-spacing:.4px;font-weight:700;white-space:nowrap}\n.brand {flex:none;display:grid;place-items:center;width:30px;height:30px;border-radius:10px;background:linear-gradient(140deg,#1baf92,#046358)}\n.brand svg {width:27px;height:27px}\n#platform,#miniState,small {color:var(--sub);font-size:11px;font-weight:500}\n#platform {padding:2px 7px;border-radius:6px;background:var(--soft);white-space:nowrap}\n#panel:not(.mini) #miniState,.mini #platform,.mini #body,.mini #theme,.mini #toast {display:none}\n#panel.mini {width:min(220px,calc(100vw - 16px));border-radius:26px}\n.mini #handle {height:46px;gap:6px;padding:0 9px}\n.mini #name {font-size:13px}\n.mini .brand {width:26px;height:26px;border-radius:50%}\n#miniState {color:var(--accent);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.spacer {flex:1}\nh2,h3,h4,p {margin:0}\nh3 {font-size:14px;letter-spacing:.3px;font-weight:650}\nh4 {font-size:13px}\np {color:var(--sub);font-size:12px;line-height:1.75;overflow-wrap:anywhere}\nbutton,input,select {font:inherit;color:inherit;line-height:1.4}\nbutton {cursor:pointer;justify-content:center;font-weight:500;border-radius:9px;min-height:32px;padding:6px 12px;gap:5px;background:var(--soft);border:0;white-space:nowrap}\nbutton:disabled {opacity:.5;cursor:default}\nbutton:not(:disabled):hover {filter:brightness(.96)}\nbutton:not(:disabled):active {transform:scale(.975)}\nbutton svg {display:block;width:16px;height:16px;flex:none}\nbutton.icon {width:30px;min-height:30px;padding:0;color:var(--sub);background:none}\n.icon svg {width:17px;height:17px}\nbutton.icon:hover,footer button:hover {background:var(--soft);color:var(--accent)}\nbutton.link {padding:0;background:none;color:var(--accent);font-size:12px}\nbutton.primary {background:#087b69;color:#fff}\nbutton:focus-visible,summary:focus-visible,input:focus-visible,select:focus-visible,[tabindex]:focus-visible {outline:2px solid var(--accent);outline-offset:1px}\nnav {padding:0 13px;height:41px;gap:2px;border-bottom:1px solid var(--line)}\nnav button {background:none;flex:1;height:100%;border-radius:0;color:var(--sub);padding:0 3px;position:relative;gap:6px}\nnav button[aria-current=true] {color:var(--accent);font-weight:bold}\nnav button[aria-current=true]:after {content:\"\";position:absolute;bottom:0;height:3px;border-radius:3px 3px 0 0;background:currentColor;width:39px}\n#badge {width:6px;height:6px;border-radius:50%;background:#ec9427;position:absolute;top:7px;right:10%}\n#scroll {flex:1;min-height:0;overflow:auto;padding:14px;scrollbar-width:thin;scrollbar-color:var(--line) transparent;overscroll-behavior:contain}\nsection {min-width:0}\n.row,label {justify-content:space-between}\n.hero {position:relative;isolation:isolate;background:linear-gradient(116deg,#0a4247 0%,#08635e 58%,#0d8971 105%);border-radius:15px;overflow:hidden;color:white;padding:14px 17px 15px}\n.waves {position:absolute;right:0;bottom:0;width:100%;height:100%;pointer-events:none;z-index:-1}\n#scene {font-size:12px;letter-spacing:.8px;color:#c1eee4}\n#status {display:flex;align-items:center;gap:6px;font-size:11px;background:#022f354d;border-radius:10px;padding:2px 9px;color:white}\n#status:before, #source:before {content:\"\";width:6px;height:6px;background:#81f8c7;border-radius:50%;flex:none}\n#status.issue:before {background:#ffbb77}\nh2 {font-size:16px;line-height:24px;margin-top:2px;font-weight:650;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}\n.meter {margin:7px 0 5px;align-items:baseline}\n.meter strong {font:600 28px/32px \"Segoe UI\",sans-serif}\n#total {color:#c0e6df;margin-left:6px;font-size:12px}\n#percent {font-size:14px;color:#e0fff3}\n#track {height:5px;border-radius:5px;background:#ffffff36;overflow:hidden}\n#bar {height:100%;width:0;background:linear-gradient(90deg,#92f4cf,#bdffdd);border-radius:5px;transition:width .2s}\n.action {margin-top:13px;gap:10px}\n#detail {font-size:12px;color:#e0f7f4;line-height:17px;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}\n#run {background:#f3fff9;color:#075c4f;font-weight:bold;min-height:34px;flex:none}\n#run:focus-visible {outline-color:white}\n#run.busy {color:#853c24;background:#fff4ea}\n.surface,details {background:var(--card);border:1px solid var(--line);border-radius:13px;padding:13px}\n#shortcuts {margin:12px 0 9px;padding:11px 13px}\n#shortcuts b,#shortcuts label {font-weight:500;white-space:nowrap;font-size:12.5px}\n.segment {display:flex;gap:2px;padding:3px;background:var(--bg);border-radius:9px;width:74%;max-width:248px}\n.segment button {flex:1;padding:0 3px;background:transparent;color:var(--sub);min-height:26px;font-size:12px;border-radius:6px}\n.segment button[aria-pressed=true] {color:var(--accent);background:var(--card);box-shadow:0 1px 5px #163a411a;font-weight:700}\n#mediaQuick {padding-top:10px;margin-top:10px;border-top:1px solid var(--line);gap:14px}\n#mediaQuick label {flex:1}\n#mediaQuick label+label {padding-left:15px;border-left:1px solid var(--line)}\ninput.switch {flex:none;margin:0;width:32px;height:19px;padding:0;border:0;appearance:none;cursor:pointer;background:#a5b4bf;border-radius:15px;display:flex;align-items:center}\ninput.switch:before {content:\"\";height:15px;width:15px;border-radius:50%;margin-left:2px;background:white;box-shadow:0 1px 3px #0002;transition:transform .15s}\ninput.switch:checked {background:#0a917a}\ninput.switch:checked:before {transform:translateX(13px)}\ninput.switch:disabled {opacity:.5;cursor:default}\n.tools {gap:3px;margin-bottom:6px}\n#activity {padding:0 2px}\n#filterLogs {font-size:11px;color:var(--sub);background:none;padding:4px 8px;min-height:25px}\n#filterLogs[aria-pressed=true] {color:var(--hot);background:var(--warn)}\n#logs {max-height:116px;overflow:auto;scrollbar-width:thin;scrollbar-color:var(--line) transparent;overscroll-behavior:contain}\n.entry {display:grid;grid-template-columns:8px 55px 1fr;gap:7px;align-items:start;padding:4px 2px;font-size:12px;line-height:19px;overflow-wrap:anywhere}\n.entry:before {content:\"\";margin-top:6px;width:6px;height:6px;border-radius:50%;background:#94a8b5}\n.entry.ok:before {background:#17a787}\n.entry.warn:before {background:#e69436}\n.entry.error:before {background:var(--error)}\n.entry time {color:var(--sub);font-size:11px}\n.entry.warn {color:var(--hot)}\n.entry.error {color:var(--error)}\nfooter {height:41px;justify-content:space-between;border-top:1px solid var(--line);padding:0 10px}\nfooter button {font-size:12px;color:var(--sub);background:none;min-height:28px;max-width:69%;padding:4px 7px;gap:7px}\n#source span {overflow:hidden;text-overflow:ellipsis}\n#source:before {background:#13a386}\n#source.off:before {background:#a6b3bd}\n#review {color:var(--accent)}\n#review.attention {color:var(--hot)}\ninput:not(.switch),select {min-height:34px;min-width:0;max-width:100%;padding:6px 9px;background:var(--card);border-radius:8px;border:1px solid var(--line)}\ninput:not(.switch)::placeholder {color:var(--sub);opacity:.8}\n.search {margin:4px 0 12px}\n.search input {flex:1}\n.search select {flex:none}\n#qList {display:grid;gap:9px}\n.question {min-width:0;overflow-wrap:anywhere}\n.question .tag {color:var(--accent);background:var(--tint);border-radius:6px;padding:2px 6px;font-size:11px}\n.question .tag.review {color:var(--hot);background:var(--warn)}\n.question .stem {font-weight:600;margin:7px 0;white-space:pre-line}\n.question .answer {color:var(--accent);white-space:pre-wrap;font-size:13px}\n.question .note {color:var(--hot)}\n.question .icon[aria-pressed=true] {color:#d88b1d}\n.question .icon[aria-pressed=true] svg {fill:currentColor}\n.question details {padding:0;border:0;margin-top:7px}\n.question summary {font-size:12px;color:var(--sub);font-weight:500}\n.question details p {margin-top:5px}\n#paging {margin-top:12px}\n.empty {padding:19px 9px;font-size:12px;text-align:center;color:var(--sub)}\ndetails {padding:12px 14px;margin-bottom:10px}\nsummary {font-weight:650;cursor:pointer;user-select:none;list-style:none}\nsummary::-webkit-details-marker {display:none}\nsummary:after {content:\"\";float:right;margin:5px 4px 0;width:6px;height:6px;border:solid var(--sub);border-width:0 1.5px 1.5px 0;transform:rotate(45deg)}\ndetails[open]>summary:after {transform:rotate(225deg);margin-top:8px}\nform label {margin:12px 0;min-height:22px}\nlabel.wide {flex-direction:column;align-items:stretch;gap:5px}\nlabel.wide input,label.wide select {width:100%;background:var(--bg)}\ninput[type=number] {width:91px}\n.buttons {margin:10px 0}\n.buttons button {flex:1;font-size:12px}\n#testResult {margin-bottom:10px;color:var(--accent)}\n.sticky {position:sticky;bottom:-14px;background:var(--bg);padding:9px 0 12px;margin-bottom:-12px;z-index:1}\n.sticky button {height:36px}\n.sticky .primary {flex:1}\n#help>.surface {margin:10px 0}\n#help p {margin:5px 0 10px}\n#help h4 {color:var(--accent)}\n#help h4:not(:first-child) {margin-top:15px}\n.guide-header,.guide-number {display:none}\n.guide-list {padding-left:16px;margin-bottom:0}\n.guide-list h3 {font-size:12px}\n#toast {position:absolute;bottom:47px;left:50%;transform:translateX(-50%);color:white;background:#152e36f5;box-shadow:0 6px 16px #00182222;padding:8px 13px;border-radius:9px;max-width:90%;width:max-content;z-index:10;pointer-events:none;overflow-wrap:anywhere}\n@media(max-width:380px) {\n  #scroll {padding:10px}\n  #handle {gap:6px;padding:0 10px}\n  #platform {font-size:10px}\n  nav {padding:0 6px}\n  nav button {gap:3px;font-size:12px}\n  #shortcuts {padding:10px}\n  #speedLine {flex-wrap:wrap}\n  .segment {width:100%;max-width:none}\n  #mediaQuick {gap:7px}\n  #mediaQuick label+label {padding-left:7px}\n  #mediaQuick label {gap:4px;font-size:12px}\n  .hero {padding:13px}\n  .buttons button {padding:5px}\n  .sticky {bottom:-10px}\n}\n@media(max-width:310px) {\n  #platform,nav svg,button.link svg {display:none}\n  #mediaQuick,.search,.action {flex-wrap:wrap}\n  #mediaQuick label+label {border-left:0;padding-left:0}\n  #panel #name {font-size:13px}\n}\n@media(prefers-reduced-motion:reduce) { *:before,#bar {transition:none!important} }";

// ui
const host = document.createElement('div');
host.id='course-helper-local';
const root=host.attachShadow({mode:'closed'});
const $ = id=>root.getElementById(id);
const all = query=>[...root.querySelectorAll(query)];
const panelIcons = {
  home:'M3 3h7v8H3z M14 3h7v5h-7z M3 15h7v6H3z M14 12h7v9h-7z',
  list:'M9 6h12M9 12h12M9 18h12M3 5l1 1 2-2M3 11l1 1 2-2M3 17l1 1 2-2',
  tune:'M3 6h4m4 0h10M3 18h10m4 0h4M9 3.5a2.5 2.5 0 1 1-.01 0M15 15.5a2.5 2.5 0 1 1-.01 0',
  help:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 4 2.83c-1 .5-1 1-1 2M12 17h.01',
  moon:'M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5',
  system:'M3 4h18v13H3zM8 21h8M12 17v4', minus:'M5 12h14',expand:'M4 10V4h6M14 4h6v6M20 14v6h-6M10 20H4v-6',
  pulse:'M2 12h5l3-9 4 18 3-9h5', play:'M7 4v16l13-8z',stop:'M5 5h14v14H5z',
  download:'M12 3v11m-5-5 5 5 5-5M4 15v5h16v-5',
  clear:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  right:'m9 5 7 7-7 7', check:'m4 12 5 5L20 6',
  star:'m12 3 2.85 5.8 6.4.9-4.62 4.52 1.1 6.37L12 17.6l-5.73 3 1.1-6.38-4.62-4.5 6.4-.93Z',
  locate:'M19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0M12 2v5M12 17v5M2 12h5M17 12h5'
};
const icon = name=>`<svg viewBox="0 0 24 24" aria-hidden="true" fill="${['play','stop'].includes(name)?'currentColor':'none'}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${panelIcons[name]}"/></svg>`;
const style=document.createElement('style');
style.textContent=PANEL_CSS;
const template=document.createElement('template');
const waves=Array.from({length:17},(_,i)=>`<path d="M ${105+i*5} 192 C ${255+i*6} ${168-i*5}, ${200+i*4} ${12+i*6},390 ${43+i*5}" fill="none" stroke="#a2ffe9" stroke-opacity=".16" stroke-width=".9"/>`).join('');
template.innerHTML=PANEL_HTML.replace('{{waves}}',waves).replace(/\{\{(\w+)\}\}/g,(_,name)=>icon(name));
root.append(style,template.content);
const panel=$('panel');
const el=(tag,cls,text)=>{
  const node=document.createElement(tag);
  if (cls) node.className=cls;
  if (text!=null) node.textContent=text;
  return node;
};
const on=(id,fn)=>$(id).addEventListener('click',fn);
let toastTimer;
function toast(message) {
  $('toast').hidden=false; $('toast').textContent=message;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>$('toast').hidden=true,3200);
}
function download(name,content,type='text/plain') {
  const url=URL.createObjectURL(new Blob(['\ufeff',content],{type:type+';charset=utf-8'}));
  const a=document.createElement('a');
  a.href=url; a.download=name; a.click();
  setTimeout(()=>URL.revokeObjectURL(url),3000);
}
const themeMedia=matchMedia('(prefers-color-scheme: dark)');
function setTheme() {
  const dark=layout.theme==='dark' || (layout.theme==='system' && themeMedia.matches);
  panel.classList.toggle('dark',dark);
  const label={system:'跟随系统',dark:'深色',light:'浅色'}[layout.theme];
  const next={system:'dark',dark:'light',light:'system'}[layout.theme];
  const title='当前'+label+'，点击切换到'+({system:'跟随系统',dark:'深色',light:'浅色'}[next]);
  $('theme').title=title;
  $('theme').setAttribute('aria-label',title);
  $('theme').innerHTML=icon({system:'system',light:'sun',dark:'moon'}[layout.theme]);
}
function persistLayout() {
  if (!write(LAYOUT,layout)) toast('未能记住面板位置与主题');
}
function place(x=layout.x,y=layout.y) {
  const maxX=Math.max(0,innerWidth-panel.offsetWidth-8);
  const maxY=Math.max(0,innerHeight-panel.offsetHeight-8);
  const left=clamp(Number.isFinite(x)?x:maxX-14,Math.min(8,maxX),maxX);
  const top=clamp(Number.isFinite(y)?y:62,Math.min(8,maxY),maxY);
  host.style.setProperty('transform',`translate3d(${Math.round(left)}px,${Math.round(top)}px,0)`,'important');
  return {x:left,y:top};
}
function fold(mini=!layout.mini,save=true) {
  layout.mini=mini;
  panel.classList.toggle('mini',mini);
  const title=(mini?'展开':'收起')+'面板 · Alt + L';
  $('fold').title=title;
  $('fold').setAttribute('aria-label',title);
  $('fold').setAttribute('aria-expanded',String(!mini));
  $('fold').innerHTML=icon(mini?'expand':'minus');
  place();
  if (save) persistLayout();
  paint('all');
}
function resetPosition() { layout.x=null; layout.y=null; fold(false); }
const handle=$('handle');
let drag=null,moveFrame=0;
handle.addEventListener('pointerdown',e=>{
  if (e.button!==0 || !e.isPrimary || e.target.closest('button')) return;
  const rect=panel.getBoundingClientRect();
  drag={id:e.pointerId,dx:e.clientX-rect.left,dy:e.clientY-rect.top};
  handle.setPointerCapture(e.pointerId);
  handle.classList.add('drag');
});
handle.addEventListener('pointermove',e=>{
  if (e.pointerId!==drag?.id) return;
  drag.x=e.clientX-drag.dx; drag.y=e.clientY-drag.dy;
  if (!moveFrame) moveFrame=requestAnimationFrame(()=>{ moveFrame=0; if (drag) place(drag.x,drag.y); });
});
function endDrag(e) {
  if (!drag || (e.pointerId!==undefined && e.pointerId!==drag.id)) return;
  cancelAnimationFrame(moveFrame); moveFrame=0;
  if (Number.isFinite(drag.x)) {
    Object.assign(layout,place(drag.x,drag.y));
    persistLayout();
  }
  drag=null;
  handle.classList.remove('drag');
}
for (const event of ['pointerup','pointercancel','lostpointercapture']) handle.addEventListener(event,endDrag);
handle.addEventListener('dblclick',e=>{ if (!e.target.closest('button')) resetPosition(); });
window.addEventListener('blur',endDrag);
window.addEventListener('resize',()=>place(),{passive:true});
themeMedia.addEventListener('change',setTheme);
on('theme',()=>{
  layout.theme={system:'dark',dark:'light',light:'system'}[layout.theme];
  setTheme(); persistLayout();
});
on('recenter',resetPosition);
on('modern',()=>{
  if (formDirty || state.busy) return toast('请先保存设置并停止任务');
  const url=new URL(location.href);
  url.searchParams.set('mooc2','1');
  location.assign(url.href);
});
on('fold',()=>fold());
window.addEventListener('keydown',e=>{
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.repeat && e.code==='KeyL' && host.isConnected) {
    e.preventDefault();
    if (e.shiftKey) resetPosition(); else fold();
  }
});
root.addEventListener('keydown',e=>{if (!e.altKey) e.stopPropagation();});
const tabs=all('[data-tab]');
function openTab(tab) {
  state.tab=tab;
  for (const b of tabs) {
    const selected=b.dataset.tab===tab;
    b.setAttribute('aria-current',String(selected));
    $(b.dataset.tab).hidden=!selected;
  }
  $('scroll').scrollTop=0;
  paint('all');
}
for (const b of all('[data-tab],[data-link]')) b.onclick=()=>openTab(b.dataset.tab || b.dataset.link);
const dirty = new Set();
let raf=0;
function paint(what='status') {
  dirty.add(what);
  if (!raf) raf=requestAnimationFrame(draw);
}
function draw() {
  raf=0;
  const total=state.total;
  $('modern').hidden=state.kind!=='chapter' || new URL(location.href).searchParams.get('mooc2')==='1';
  const review=state.questions.filter(q=>q.status==='review').length;
  const percent=total?Math.round(100*state.done/total):0;
  $('miniState').textContent=state.activity+(total?' '+percent+'%':'');
  if (layout.mini) {dirty.clear();return;}
  $('badge').hidden=!review;
  $('platform').textContent=state.kind==='zhs'?'知到智慧树':'超星学习通';
  const order=sources();
  const sourceText=order.map(s=>s==='model'?config.model:'自备题库').join(' → ') || '配置答题来源';
  $('source').replaceChildren(el('span','',sourceText));
  $('source').title=sourceText+' · 点击设置';
  $('source').classList.toggle('off',!order.length);
  $('review').textContent=review?`${review} 题待复核  ›`:'题目记录  ›';
  $('review').classList.toggle('attention',!!review);
  if (state.tab==='home') {
    const chapter=state.kind==='chapter',catalog=state.kind==='catalog';
    $('scene').textContent=kinds[state.kind];
    $('course').textContent=state.course || (catalog?'请先选择一节课程':chapter?'当前章节':'当前页面');
    $('course').title=$('course').textContent;
    $('status').textContent=state.activity;
    $('status').classList.toggle('issue',state.issue || !!review);
    $('detail').textContent=state.detail || (catalog?'进入具体章节后开始学习':chapter?'开始后识别本页任务点':order.length?'准备读取本页题目':'可先扫描题目，或配置答题来源');
    $('detail').title=$('detail').textContent;
    $('count').textContent=state.done;
    $('total').textContent=` / ${total||'—'} ${state.unit}`;
    $('percent').textContent=percent+'%';
    $('bar').style.width=percent+'%';
    $('track').setAttribute('aria-valuenow',String(percent));
    $('run').innerHTML=state.busy?icon('stop')+'停止任务':catalog?icon('tune')+'设置':icon('play')+
      (state.activity!=='就绪'?'重新开始':chapter?'开始学习':order.length?'开始答题':'扫描题目');
    $('run').classList.toggle('busy',state.busy);
    $('shortcuts').hidden=catalog;
    $('speedLine').hidden=$('mediaQuick').hidden=!chapter;
    $('workQuick').hidden=chapter;
    for (const b of all('[data-rate]')) b.setAttribute('aria-pressed',String(Number(b.dataset.rate)===config.rate));
    for (const box of all('[data-quick]')) {
      box.checked=config[box.dataset.quick];
      box.disabled=state.busy && box.dataset.quick==='fill';
    }
    if (dirty.has('all') || dirty.has('logs')) renderLogs();
  }
  if (state.tab==='questions' && (dirty.has('all') || dirty.has('questions'))) renderQuestions();
  dirty.clear();
}
function renderLogs() {
  const root=$('logs');
  const oldTop=root.scrollTop;
  const logs=state.logs.filter(l=>state.logFilter==='all' || ['warn','error'].includes(l.type));
  const nodes=logs.map(l=>{
    const node=el('div','entry '+l.type);
    node.append(el('time','',l.time),el('span','',l.message));
    return node;
  });
  root.replaceChildren(...(nodes.length?nodes:[el('div','empty',state.logFilter==='all'?'暂无运行记录':'没有异常记录')]));
  if (oldTop>0) root.scrollTop=oldTop;
}
on('filterLogs',()=>{
  state.logFilter=state.logFilter==='all'?'errors':'all';
  $('filterLogs').setAttribute('aria-pressed',String(state.logFilter!=='all')); paint('logs');
});
on('clearLog',()=>{state.logs=[];paint('logs');});
on('saveLog',()=>{
  if (!state.logs.length) return toast('暂无运行记录');
  download('学习记录.txt',state.logs.slice().reverse().map(l=>l.time+'  '+l.message).join('\n'));
});
on('run',()=>{
  if (state.busy) return stop();
  if (state.kind==='catalog') return openTab('settings');
  if (formDirty) {openTab('settings');return toast('请先保存或撤销设置');}
  start();
});
const perPage=10;
function filteredRows() {
  const keyword=$('search').value.trim().toLowerCase();
  return state.questions.filter(r=>(state.filter==='all' || (state.filter==='star'?r.star:r.status===state.filter)) &&
    (!keyword || [r.title,...r.answers,r.reason,...r.options].join(' ').toLowerCase().includes(keyword)));
}
function renderQuestions() {
  const rows=filteredRows(), pages=Math.max(1,Math.ceil(rows.length/perPage));
  state.page=clamp(state.page,0,pages-1);
  $('qTitle').textContent=`本页题目 · ${state.questions.length}`;
  $('paging').hidden=pages<2;
  $('prev').disabled=state.page===0;
  $('next').disabled=state.page>=pages-1;
  $('pageText').textContent=`${state.page+1} / ${pages}`;
  $('saveQuestions').disabled=!rows.length;
  const nodes=rows.slice(state.page*perPage,(state.page+1)*perPage).map(q=>{
    const node=el('article','surface question'), header=el('div','row');
    const title=el('b','',`${String(q.no).padStart(2,'0')}　${q.type}`);
    const tag=el('span','tag '+q.status,({ok:'已填写',pending:'等待中',asking:'查询中',review:'待复核'})[q.status]);
    header.append(title,tag,el('div','spacer'));
    for (const [name,label] of [['star','标记重点'],['locate','定位原题']]) {
      const btn=el('button','icon');
      btn.title=label; btn.setAttribute('aria-label',label);
      btn.innerHTML=icon(name);
      if (name==='star') {
        btn.setAttribute('aria-pressed',String(!!q.star));
        btn.onclick=()=>{q.star=!q.star;paint('questions');};
      } else btn.onclick=()=>{
        const target=q.target?.deref();
        if (!target?.isConnected || !target.ownerDocument.defaultView) return toast('原题已不在当前页面');
        target.scrollIntoView({block:'center',behavior:'smooth'});
        target.animate?.([{outline:'3px solid #0dae91'},{outline:'3px solid transparent'}],{duration:2000});
      };
      header.append(btn);
    }
    node.append(header,el('div','stem',q.title || '未读取到题干'));
    if (q.answers.length) node.append(el('p','answer',q.answers.join('、')),el('small','',q.source+(q.confidence==='tiku'?'命中':' · 自评把握'+LLM_CONFIDENCE_LABELS[q.confidence])));
    if (q.note) node.append(el('p','note',q.note));
    if (q.options.length || q.reason) {
      const details=el('details');
      details.open=!!q.expanded;
      details.ontoggle=()=>{q.expanded=details.open;};
      details.append(el('summary','',q.reason?'查看选项与依据':'查看选项'));
      q.options.forEach((text,i)=>details.append(el('p','',formatChoiceOption(i,text))));
      if (q.reason) details.append(el('p','',q.reason));
      node.append(details);
    }
    return node;
  });
  $('qList').replaceChildren(...(nodes.length ? nodes : [el('div','empty',state.questions.length?'没有符合筛选条件的题目':'开始任务后，题目和参考答案会显示在这里')]));
}
function resetList(){
  state.filter=$('filter').value; state.page=0;paint('questions');
}
$('search').oninput=resetList;
$('filter').onchange=resetList;
$('review').onclick=()=>{
  $('filter').value=state.questions.some(q=>q.status==='review')?'review':'all';
  $('search').value='';resetList();openTab('questions');
};
for (const id of ['prev','next']) on(id,()=>{state.page+=id==='next'?1:-1; $('scroll').scrollTop=0;paint('questions');});
on('saveQuestions',()=>{
  const lines=filteredRows().map(q=>[`${q.no}. ${q.star?'★ ':''}${q.title}`,
    ...q.options.map((v,i)=>formatChoiceOption(i,v)),'参考答案　'+(q.answers.join('、')||'暂无'),
    q.reason,q.note].filter(Boolean).join('\n'));
  if (lines.length) download('复习笔记.txt',lines.join('\n\n'));
});

// settings
const form=$('form');
const input = key=>form.elements.namedItem(key);
const secretKeys=['apiKey','token'];
const sensitive = ['baseUrl','bankUrl','apiKey','token','autoStart','autoSubmit','autoNext','quiz','examNext','zhsNext','vision','fill'];
let formDirty=false, pendingTest=null, forgetSecrets=false;
function dirtyForm(value=true) {
  formDirty=value;
  $('save').textContent=value?'保存修改':'保存设置';
}
function refreshFields() {
  $('modelFields').hidden=input('strategy').value==='tiku_only';
  $('bankFields').hidden=input('strategy').value==='llm_only';
  for (const key of ['autoSubmit','quiz','examNext','zhsNext']) input(key).disabled=!input('fill').checked;
  input('threshold').disabled=!input('autoSubmit').checked || !input('fill').checked;
}
function updateSecrets() {
  for (const [key,url] of [['apiKey','baseUrl'],['token','bankUrl']]) {
    input(key).value='';
    input(key).placeholder=(!forgetSecrets && input(url).value.trim()===config[url] && config[key])?
      '已保存，留空沿用':'请输入'+(key==='apiKey'?' API 密钥':'题库密钥（可选）');
  }
}
function resetForm() {
  pendingTest?.abort();
  forgetSecrets=false;
  for (const [key,value] of Object.entries(config)) {
    if (secretKeys.includes(key)) continue;
    if (typeof value==='boolean') input(key).checked=value;
    else input(key).value=value;
  }
  updateSecrets();refreshFields();dirtyForm(false);
  $('testResult').textContent='测试会向所填接口发送一句“你好”，可能产生费用。';
  $('modelList').replaceChildren();
}
function draft() {
  const result={};
  for (const [key,def] of Object.entries(baseDefaults)) {
    const field=input(key);
    if (typeof def==='boolean') result[key]=field.checked;
    else if (typeof def==='number') result[key]=Number(field.value);
    else result[key]=field.value.trim();
  }
  for (const [key,url] of [['apiKey','baseUrl'],['token','bankUrl']]) {
    if (forgetSecrets || result[url]!==config[url]) continue;
    if (!result[key]) result[key]=config[key];
  }
  return result;
}
function commit(c) {
  const current=read(CFG);
  if (storageErrors.has(CFG)) {
    toast('设置存储无法正常读取，请先检查脚本管理器');
    return false;
  }
  if (JSON.stringify(current)!==JSON.stringify(saved)) {
    toast('其他页面改过配置。停止任务后，点设置中的“撤销修改”载入最新值');
    return false;
  }
  if (!write(CFG,c)) { toast('保存失败，请检查脚本管理器的存储权限');return false; }
  saved=c;
  config=c;
  paint('all');
  return true;
}
form.addEventListener('input',e=>{
  if (e.target.id==='file') return;
  dirtyForm();
  pendingTest?.abort();
  $('testResult').textContent='设置已修改。测试使用当前输入，保存后才用于答题。';
  if (['baseUrl','bankUrl'].includes(e.target.name)) {
    const model=e.target.name==='baseUrl',key=model?'apiKey':'token';
    input(key).value='';
    input(key).placeholder=(!forgetSecrets && config[key] && e.target.value.trim()===config[e.target.name])?
      '已保存，留空沿用':'地址已改变，请重新输入密钥';
    if (model) $('modelList').replaceChildren();
  }
  refreshFields();
});
form.addEventListener('invalid',e=>{
  const details=e.target.closest('details');
  if (details) details.open=true;
},true);
form.onsubmit=e=>{
  e.preventDefault();
  if (state.busy) return toast('请先在概览停止任务，再保存修改');
  const next=draft();
  try {
    if (next.low>next.high) throw Error('答题间隔下限不能大于上限');
    if (next.baseUrl) endpoint(next.baseUrl);
    if (next.bankUrl) endpoint(next.bankUrl,false);
    if (next.apiKey && !next.baseUrl || next.token && !next.bankUrl) throw Error('请同时填写密钥对应的接口地址');
    if (!next.fill) for (const key of ['autoSubmit','quiz','examNext','zhsNext']) next[key]=false;
    if (commit(normalize(next))) {
      resetForm();
      toast(sources().length?'设置已保存':'已保存，答题来源尚未配齐');
      log('已保存设置','ok');
    }
  } catch (err) {toast(err.message);}
};
on('reset',()=>{
  if (state.busy) return toast('请先停止本轮任务');
  const latest=read(CFG);
  if (latest && !storageErrors.has(CFG)) {
    saved=latest;
    config=normalize(latest);
  }
  resetForm();paint('all');toast('已撤销修改并重新读取设置');
});
on('forget',()=>{pendingTest?.abort();forgetSecrets=true;updateSecrets();dirtyForm();toast('点击保存后移除新版密钥，撤销可恢复');});
function quick(key,value) {
  if (formDirty) { paint();toast('请先保存或撤销设置');return; }
  if (commit({...config,[key]:value})) {
    if (key==='rate' || key==='muted') applyMediaSettings(state.media);
    resetForm();
  } else paint();
}
for (const b of all('[data-rate]')) b.onclick=()=>quick('rate',Number(b.dataset.rate));
for (const b of all('[data-quick]')) b.onchange=()=>quick(b.dataset.quick,b.checked);
on('exportConfig',()=>{
  const prefs={};
  for (const key of Object.keys(config)) if (!sensitive.includes(key) && key!=='model') prefs[key]=config[key];
  download('学习助手偏好.json',JSON.stringify({format:'course-panel-1',prefs},null,2),'application/json');
});
on('importConfig',()=>$('file').click());
$('file').onchange=async e=>{
  const file=e.target.files?.[0];
  e.target.value='';
  if (!file) return;
  try {
    if (file.size>32000) throw Error();
    const doc=JSON.parse((await file.text()).replace(/^\uFEFF/,''));
    if (doc.format!=='course-panel-1' || !isObject(doc.prefs)) throw Error();
    const prefs=normalize({...draft(),...doc.prefs});
    for (const key of Object.keys(config)) {
      if (sensitive.includes(key) || key==='model') continue;
      if (typeof prefs[key]==='boolean') input(key).checked=prefs[key]; else input(key).value=prefs[key];
    }
    refreshFields();dirtyForm();toast('偏好已导入，请核对后保存');
  } catch {toast('无法读取，请选择新版导出的偏好文件');}
};
async function testModel(list) {
  if (pendingTest) return;
  const controller=new AbortController();
  pendingTest=controller;
  const ctx={signal:controller.signal,current:()=>pendingTest===controller && !controller.signal.aborted};
  $('test').disabled=$('models').disabled=true;
  $('testResult').textContent='正在连接模型服务…';
  try {
    const c=draft();
    endpoint(c.baseUrl);
    if (!c.apiKey || (!list && !c.model)) throw Error('请填写 API 密钥'+(list?'':'和模型名称'));
    if (list) {
      const models=await listModels(c,ctx);
      check(ctx);
      $('modelList').replaceChildren(...models.slice(0,1000).map(m=>new Option(m,m)));
      $('testResult').textContent=`已获取 ${models.length} 个模型。在名称框中输入关键词筛选。`;
      input('model').focus();input('model').select();
    } else {
      await chat(c,[{role:'user',content:'你好，请只回复 OK'}],ctx,false);
      check(ctx);
      $('testResult').textContent='连接成功，模型已返回内容。';
    }
  } catch (e) { if (!isAbort(e)) $('testResult').textContent=e.message; }
  finally {pendingTest=null;$('test').disabled=$('models').disabled=false;}
}
on('models',()=>testModel(true));
on('test',()=>testModel(false));
// boot
let routeUrl='', currentRoot=null, currentDoc=null, routeTimer, watchRoot;
function refreshRoute(force=false) {
  const kind=route();
  const newRoot=kind==='chapter'?chapterRoot():null;
  const doc=newRoot?.contentDocument;
  if (!force && routeUrl===location.href && newRoot===currentRoot && doc===currentDoc) return;
  const follow=state.followNext>Date.now();
  const wasBusy=state.busy;
  const firstFrame=routeUrl===location.href && !currentRoot && newRoot && wasBusy;
  const initialDoc=routeUrl===location.href && newRoot && currentRoot===newRoot && wasBusy &&
      (!currentDoc || currentDoc.URL==='about:blank');
  routeUrl=location.href;
  currentRoot=newRoot; currentDoc=doc;
  watchRoot?.disconnect();
  if (kind==='chapter') {
    watchRoot=new MutationObserver(changes=>{
      if (changes.some(r=>r.type==='attributes'?r.target===currentRoot:
        [...r.addedNodes,...r.removedNodes].some(n=>n.nodeType===1 && (n.matches('iframe') || n.querySelector('iframe'))))) scheduleRoute();
    });
    watchRoot.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['src']});
  }
  if (firstFrame || initialDoc) return;
  stop('已切换页面，旧任务已停止');
  pendingTest?.abort();
  if (!kind) { host.remove(); state.kind='';return; }
  const fresh=!host.isConnected;
  if (fresh) {
    document.body.append(host);
    setTheme();resetForm();openTab('home');fold(!!layout.mini,false);
  }
  state.kind=kind;state.questions=[];state.course=pickCourseContext(document);
  state.done=state.total=0;state.issue=false;state.unit=kind==='chapter'?'任务点':'题';
  $('search').value='';$('filter').value='all';resetList();
  status('就绪');
  log(`已进入${kinds[kind]}`,'ok');
  if (fresh) {
    if (legacy) log('已读取旧版偏好，请核对设置后保存。自动提交与发图默认关闭');
    if (storageErrors.size) log('部分设置读取失败，已使用默认值','warn');
    if (!sources().length) log('答题服务未配置，可在设置中添加模型或题库');
    if (config.autoSubmit || config.quiz) log('已开启部分自动提交功能，请核对设置','warn');
  }
  paint('all');
  if (kind==='chapter' && !formDirty && (config.autoStart || follow)) start();
}
function scheduleRoute() {
  clearTimeout(routeTimer);
  routeTimer=setTimeout(()=>refreshRoute(),120);
}
window.addEventListener('popstate',scheduleRoute);
window.addEventListener('hashchange',scheduleRoute);
window.navigation?.addEventListener('navigatesuccess',scheduleRoute);
document.addEventListener('load',e=>{
  if (state.kind==='chapter' && e.target?.tagName==='IFRAME') scheduleRoute();
},true);
window.addEventListener('pagehide',()=>{
  clearTimeout(routeTimer);watchRoot?.disconnect();
  stop('页面已离开');pendingTest?.abort();
});
window.addEventListener('pageshow',e=>{if (e.persisted) refreshRoute(true);});
if (typeof GM_registerMenuCommand==='function') {
  GM_registerMenuCommand('找回学习助手',()=>{if (host.isConnected) {resetPosition();openTab('home');} else refreshRoute(true);});
  GM_registerMenuCommand('停止当前任务',()=>stop());
}
refreshRoute(true);
let decoder;
function restoreFonts(doc) {
  if (!decoder) decoder=fontModule();
  return decoder(doc);
}
function fontModule() {
  /* MIT License

Copyright © 2011 Sebastian Tschan, https://blueimp.net

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. */
  /*
 * JavaScript MD5
 * https://github.com/blueimp/JavaScript-MD5
 *
 * Copyright 2011, Sebastian Tschan
 * https://blueimp.net
 *
 * Licensed under the MIT license:
 * https://opensource.org/licenses/MIT
 *
 * Based on
 * A JavaScript implementation of the RSA Data Security, Inc. MD5 Message
 * Digest Algorithm, as defined in RFC 1321.
 * Version 2.2 Copyright (C) Paul Johnston 1999 - 2009
 * Other contributors: Greg Holt, Andrew Kepert, Ydnar, Lostinet
 * Distributed under the BSD License
 * See http://pajhome.org.uk/crypt/md5 for more info.
 */

/* global define */

/* eslint-disable strict */


const md5 = (()=>{
function safeAdd(x, y) {
    var lsw = (x & 0xffff) + (y & 0xffff)
    var msw = (x >> 16) + (y >> 16) + (lsw >> 16)
    return (msw << 16) | (lsw & 0xffff)
  }

  /**
   * Bitwise rotate a 32-bit number to the left.
   *
   * @param {number} num 32-bit number
   * @param {number} cnt Rotation count
   * @returns {number} Rotated number
   */
  function bitRotateLeft(num, cnt) {
    return (num << cnt) | (num >>> (32 - cnt))
  }

  /**
   * Basic operation the algorithm uses.
   *
   * @param {number} q q
   * @param {number} a a
   * @param {number} b b
   * @param {number} x x
   * @param {number} s s
   * @param {number} t t
   * @returns {number} Result
   */
  function md5cmn(q, a, b, x, s, t) {
    return safeAdd(bitRotateLeft(safeAdd(safeAdd(a, q), safeAdd(x, t)), s), b)
  }
  /**
   * Basic operation the algorithm uses.
   *
   * @param {number} a a
   * @param {number} b b
   * @param {number} c c
   * @param {number} d d
   * @param {number} x x
   * @param {number} s s
   * @param {number} t t
   * @returns {number} Result
   */
  function md5ff(a, b, c, d, x, s, t) {
    return md5cmn((b & c) | (~b & d), a, b, x, s, t)
  }
  /**
   * Basic operation the algorithm uses.
   *
   * @param {number} a a
   * @param {number} b b
   * @param {number} c c
   * @param {number} d d
   * @param {number} x x
   * @param {number} s s
   * @param {number} t t
   * @returns {number} Result
   */
  function md5gg(a, b, c, d, x, s, t) {
    return md5cmn((b & d) | (c & ~d), a, b, x, s, t)
  }
  /**
   * Basic operation the algorithm uses.
   *
   * @param {number} a a
   * @param {number} b b
   * @param {number} c c
   * @param {number} d d
   * @param {number} x x
   * @param {number} s s
   * @param {number} t t
   * @returns {number} Result
   */
  function md5hh(a, b, c, d, x, s, t) {
    return md5cmn(b ^ c ^ d, a, b, x, s, t)
  }
  /**
   * Basic operation the algorithm uses.
   *
   * @param {number} a a
   * @param {number} b b
   * @param {number} c c
   * @param {number} d d
   * @param {number} x x
   * @param {number} s s
   * @param {number} t t
   * @returns {number} Result
   */
  function md5ii(a, b, c, d, x, s, t) {
    return md5cmn(c ^ (b | ~d), a, b, x, s, t)
  }

  /**
   * Calculate the MD5 of an array of little-endian words, and a bit length.
   *
   * @param {Array} x Array of little-endian words
   * @param {number} len Bit length
   * @returns {Array<number>} MD5 Array
   */
  function binlMD5(x, len) {
    /* append padding */
    x[len >> 5] |= 0x80 << len % 32
    x[(((len + 64) >>> 9) << 4) + 14] = len

    var i
    var olda
    var oldb
    var oldc
    var oldd
    var a = 1732584193
    var b = -271733879
    var c = -1732584194
    var d = 271733878

    for (i = 0; i < x.length; i += 16) {
      olda = a
      oldb = b
      oldc = c
      oldd = d

      a = md5ff(a, b, c, d, x[i], 7, -680876936)
      d = md5ff(d, a, b, c, x[i + 1], 12, -389564586)
      c = md5ff(c, d, a, b, x[i + 2], 17, 606105819)
      b = md5ff(b, c, d, a, x[i + 3], 22, -1044525330)
      a = md5ff(a, b, c, d, x[i + 4], 7, -176418897)
      d = md5ff(d, a, b, c, x[i + 5], 12, 1200080426)
      c = md5ff(c, d, a, b, x[i + 6], 17, -1473231341)
      b = md5ff(b, c, d, a, x[i + 7], 22, -45705983)
      a = md5ff(a, b, c, d, x[i + 8], 7, 1770035416)
      d = md5ff(d, a, b, c, x[i + 9], 12, -1958414417)
      c = md5ff(c, d, a, b, x[i + 10], 17, -42063)
      b = md5ff(b, c, d, a, x[i + 11], 22, -1990404162)
      a = md5ff(a, b, c, d, x[i + 12], 7, 1804603682)
      d = md5ff(d, a, b, c, x[i + 13], 12, -40341101)
      c = md5ff(c, d, a, b, x[i + 14], 17, -1502002290)
      b = md5ff(b, c, d, a, x[i + 15], 22, 1236535329)

      a = md5gg(a, b, c, d, x[i + 1], 5, -165796510)
      d = md5gg(d, a, b, c, x[i + 6], 9, -1069501632)
      c = md5gg(c, d, a, b, x[i + 11], 14, 643717713)
      b = md5gg(b, c, d, a, x[i], 20, -373897302)
      a = md5gg(a, b, c, d, x[i + 5], 5, -701558691)
      d = md5gg(d, a, b, c, x[i + 10], 9, 38016083)
      c = md5gg(c, d, a, b, x[i + 15], 14, -660478335)
      b = md5gg(b, c, d, a, x[i + 4], 20, -405537848)
      a = md5gg(a, b, c, d, x[i + 9], 5, 568446438)
      d = md5gg(d, a, b, c, x[i + 14], 9, -1019803690)
      c = md5gg(c, d, a, b, x[i + 3], 14, -187363961)
      b = md5gg(b, c, d, a, x[i + 8], 20, 1163531501)
      a = md5gg(a, b, c, d, x[i + 13], 5, -1444681467)
      d = md5gg(d, a, b, c, x[i + 2], 9, -51403784)
      c = md5gg(c, d, a, b, x[i + 7], 14, 1735328473)
      b = md5gg(b, c, d, a, x[i + 12], 20, -1926607734)

      a = md5hh(a, b, c, d, x[i + 5], 4, -378558)
      d = md5hh(d, a, b, c, x[i + 8], 11, -2022574463)
      c = md5hh(c, d, a, b, x[i + 11], 16, 1839030562)
      b = md5hh(b, c, d, a, x[i + 14], 23, -35309556)
      a = md5hh(a, b, c, d, x[i + 1], 4, -1530992060)
      d = md5hh(d, a, b, c, x[i + 4], 11, 1272893353)
      c = md5hh(c, d, a, b, x[i + 7], 16, -155497632)
      b = md5hh(b, c, d, a, x[i + 10], 23, -1094730640)
      a = md5hh(a, b, c, d, x[i + 13], 4, 681279174)
      d = md5hh(d, a, b, c, x[i], 11, -358537222)
      c = md5hh(c, d, a, b, x[i + 3], 16, -722521979)
      b = md5hh(b, c, d, a, x[i + 6], 23, 76029189)
      a = md5hh(a, b, c, d, x[i + 9], 4, -640364487)
      d = md5hh(d, a, b, c, x[i + 12], 11, -421815835)
      c = md5hh(c, d, a, b, x[i + 15], 16, 530742520)
      b = md5hh(b, c, d, a, x[i + 2], 23, -995338651)

      a = md5ii(a, b, c, d, x[i], 6, -198630844)
      d = md5ii(d, a, b, c, x[i + 7], 10, 1126891415)
      c = md5ii(c, d, a, b, x[i + 14], 15, -1416354905)
      b = md5ii(b, c, d, a, x[i + 5], 21, -57434055)
      a = md5ii(a, b, c, d, x[i + 12], 6, 1700485571)
      d = md5ii(d, a, b, c, x[i + 3], 10, -1894986606)
      c = md5ii(c, d, a, b, x[i + 10], 15, -1051523)
      b = md5ii(b, c, d, a, x[i + 1], 21, -2054922799)
      a = md5ii(a, b, c, d, x[i + 8], 6, 1873313359)
      d = md5ii(d, a, b, c, x[i + 15], 10, -30611744)
      c = md5ii(c, d, a, b, x[i + 6], 15, -1560198380)
      b = md5ii(b, c, d, a, x[i + 13], 21, 1309151649)
      a = md5ii(a, b, c, d, x[i + 4], 6, -145523070)
      d = md5ii(d, a, b, c, x[i + 11], 10, -1120210379)
      c = md5ii(c, d, a, b, x[i + 2], 15, 718787259)
      b = md5ii(b, c, d, a, x[i + 9], 21, -343485551)

      a = safeAdd(a, olda)
      b = safeAdd(b, oldb)
      c = safeAdd(c, oldc)
      d = safeAdd(d, oldd)
    }
    return [a, b, c, d]
  }

  /**
   * Convert an array of little-endian words to a string
   *
   * @param {Array<number>} input MD5 Array
   * @returns {string} MD5 string
   */
  function binl2rstr(input) {
    var i
    var output = ''
    var length32 = input.length * 32
    for (i = 0; i < length32; i += 8) {
      output += String.fromCharCode((input[i >> 5] >>> i % 32) & 0xff)
    }
    return output
  }

  /**
   * Convert a raw string to an array of little-endian words
   * Characters >255 have their high-byte silently ignored.
   *
   * @param {string} input Raw input string
   * @returns {Array<number>} Array of little-endian words
   */
  function rstr2binl(input) {
    var i
    var output = []
    output[(input.length >> 2) - 1] = undefined
    for (i = 0; i < output.length; i += 1) {
      output[i] = 0
    }
    var length8 = input.length * 8
    for (i = 0; i < length8; i += 8) {
      output[i >> 5] |= (input.charCodeAt(i / 8) & 0xff) << i % 32
    }
    return output
  }

  /**
   * Calculate the MD5 of a raw string
   *
   * @param {string} s Input string
   * @returns {string} Raw MD5 string
   */
  function rstrMD5(s) {
    return binl2rstr(binlMD5(rstr2binl(s), s.length * 8))
  }

  /**
   * Calculates the HMAC-MD5 of a key and some data (raw strings)
   *
   * @param {string} key HMAC key
   * @param {string} data Raw input string
   * @returns {string} Raw MD5 string
   */
  function rstrHMACMD5(key, data) {
    var i
    var bkey = rstr2binl(key)
    var ipad = []
    var opad = []
    var hash
    ipad[15] = opad[15] = undefined
    if (bkey.length > 16) {
      bkey = binlMD5(bkey, key.length * 8)
    }
    for (i = 0; i < 16; i += 1) {
      ipad[i] = bkey[i] ^ 0x36363636
      opad[i] = bkey[i] ^ 0x5c5c5c5c
    }
    hash = binlMD5(ipad.concat(rstr2binl(data)), 512 + data.length * 8)
    return binl2rstr(binlMD5(opad.concat(hash), 512 + 128))
  }

  /**
   * Convert a raw string to a hex string
   *
   * @param {string} input Raw input string
   * @returns {string} Hex encoded string
   */
  function rstr2hex(input) {
    var hexTab = '0123456789abcdef'
    var output = ''
    var x
    var i
    for (i = 0; i < input.length; i += 1) {
      x = input.charCodeAt(i)
      output += hexTab.charAt((x >>> 4) & 0x0f) + hexTab.charAt(x & 0x0f)
    }
    return output
  }

  /**
   * Encode a string as UTF-8
   *
   * @param {string} input Input string
   * @returns {string} UTF8 string
   */
  function str2rstrUTF8(input) {
    return unescape(encodeURIComponent(input))
  }

  /**
   * Encodes input string as raw MD5 string
   *
   * @param {string} s Input string
   * @returns {string} Raw MD5 string
   */
  function rawMD5(s) {
    return rstrMD5(str2rstrUTF8(s))
  }
  /**
   * Encodes input string as Hex encoded string
   *
   * @param {string} s Input string
   * @returns {string} Hex encoded string
   */
  function hexMD5(s) {
    return rstr2hex(rawMD5(s))
  }
  /**
   * Calculates the raw HMAC-MD5 for the given key and data
   *
   * @param {string} k HMAC key
   * @param {string} d Input string
   * @returns {string} Raw MD5 string
   */
  function rawHMACMD5(k, d) {
    return rstrHMACMD5(str2rstrUTF8(k), str2rstrUTF8(d))
  }
  /**
   * Calculates the Hex encoded HMAC-MD5 for the given key and data
   *
   * @param {string} k HMAC key
   * @param {string} d Input string
   * @returns {string} Raw MD5 string
   */
  function hexHMACMD5(k, d) {
    return rstr2hex(rawHMACMD5(k, d))
  }

  /**
   * Calculates MD5 value for a given string.
   * If a key is provided, calculates the HMAC-MD5 value.
   * Returns a Hex encoded string unless the raw argument is given.
   *
   * @param {string} string Input string
   * @param {string} [key] HMAC key
   * @param {boolean} [raw] Raw output switch
   * @returns {string} MD5 output
   */
  function md5(string, key, raw) {
    if (!key) {
      if (!raw) {
        return hexMD5(string)
      }
      return rawMD5(string)
    }
    if (!raw) {
      return hexHMACMD5(key, string)
    }
    return rawHMACMD5(key, string)
  }

  return md5;
})();
  var Typr$1 = {};
var Typr = {};
Typr.parse = function(buff) {
  var bin = Typr._bin;
  var data = new Uint8Array(buff);
  var tag = bin.readASCII(data, 0, 4);
  if (tag == "ttcf") {
    var offset = 4;
    bin.readUshort(data, offset);
    offset += 2;
    bin.readUshort(data, offset);
    offset += 2;
    var numF = bin.readUint(data, offset);
    offset += 4;
    var fnts = [];
    for (var i = 0; i < numF; i++) {
      var foff = bin.readUint(data, offset);
      offset += 4;
      fnts.push(Typr._readFont(data, foff));
    }
    return fnts;
  } else
    return [Typr._readFont(data, 0)];
};
Typr._readFont = function(data, offset) {
  var bin = Typr._bin;
  var ooff = offset;
  bin.readFixed(data, offset);
  offset += 4;
  var numTables = bin.readUshort(data, offset);
  offset += 2;
  bin.readUshort(data, offset);
  offset += 2;
  bin.readUshort(data, offset);
  offset += 2;
  bin.readUshort(data, offset);
  offset += 2;
  var tags = [
    "cmap",
    "head",
    "hhea",
    "maxp",
    "hmtx",
    "name",
    "OS/2",
    "post",
    //"cvt",
    //"fpgm",
    "loca",
    "glyf",
    "kern",
    //"prep"
    //"gasp"
    "CFF ",
    "GPOS",
    "GSUB",
    "SVG "
    //"VORG",
  ];
  var obj = { _data: data, _offset: ooff };
  var tabs = {};
  for (var i = 0; i < numTables; i++) {
    var tag = bin.readASCII(data, offset, 4);
    offset += 4;
    bin.readUint(data, offset);
    offset += 4;
    var toffset = bin.readUint(data, offset);
    offset += 4;
    var length = bin.readUint(data, offset);
    offset += 4;
    tabs[tag] = { offset: toffset, length };
  }
  for (var i = 0; i < tags.length; i++) {
    var t = tags[i];
    if (tabs[t])
      obj[t.trim()] = Typr[t.trim()].parse(data, tabs[t].offset, tabs[t].length, obj);
  }
  return obj;
};
Typr._tabOffset = function(data, tab, foff) {
  var bin = Typr._bin;
  var numTables = bin.readUshort(data, foff + 4);
  var offset = foff + 12;
  for (var i = 0; i < numTables; i++) {
    var tag = bin.readASCII(data, offset, 4);
    offset += 4;
    bin.readUint(data, offset);
    offset += 4;
    var toffset = bin.readUint(data, offset);
    offset += 4;
    bin.readUint(data, offset);
    offset += 4;
    if (tag == tab)
      return toffset;
  }
  return 0;
};
Typr._bin = {
  readFixed: function(data, o) {
    return (data[o] << 8 | data[o + 1]) + (data[o + 2] << 8 | data[o + 3]) / (256 * 256 + 4);
  },
  readF2dot14: function(data, o) {
    var num = Typr._bin.readShort(data, o);
    return num / 16384;
  },
  readInt: function(buff, p) {
    return Typr._bin._view(buff).getInt32(p);
  },
  readInt8: function(buff, p) {
    return Typr._bin._view(buff).getInt8(p);
  },
  readShort: function(buff, p) {
    return Typr._bin._view(buff).getInt16(p);
  },
  readUshort: function(buff, p) {
    return Typr._bin._view(buff).getUint16(p);
  },
  readUshorts: function(buff, p, len) {
    var arr = [];
    for (var i = 0; i < len; i++)
      arr.push(Typr._bin.readUshort(buff, p + i * 2));
    return arr;
  },
  readUint: function(buff, p) {
    return Typr._bin._view(buff).getUint32(p);
  },
  readUint64: function(buff, p) {
    return Typr._bin.readUint(buff, p) * (4294967295 + 1) + Typr._bin.readUint(buff, p + 4);
  },
  readASCII: function(buff, p, l) {
    var s = "";
    for (var i = 0; i < l; i++)
      s += String.fromCharCode(buff[p + i]);
    return s;
  },
  readUnicode: function(buff, p, l) {
    var s = "";
    for (var i = 0; i < l; i++) {
      var c = buff[p++] << 8 | buff[p++];
      s += String.fromCharCode(c);
    }
    return s;
  },
  _tdec: typeof window !== "undefined" && window["TextDecoder"] ? new window["TextDecoder"]() : null,
  readUTF8: function(buff, p, l) {
    var tdec = Typr._bin._tdec;
    if (tdec && p == 0 && l == buff.length)
      return tdec["decode"](buff);
    return Typr._bin.readASCII(buff, p, l);
  },
  readBytes: function(buff, p, l) {
    var arr = [];
    for (var i = 0; i < l; i++)
      arr.push(buff[p + i]);
    return arr;
  },
  readASCIIArray: function(buff, p, l) {
    var s = [];
    for (var i = 0; i < l; i++)
      s.push(String.fromCharCode(buff[p + i]));
    return s;
  },
  _view: function(buff) {
    return buff._dataView || (buff._dataView = buff.buffer ? new DataView(buff.buffer, buff.byteOffset, buff.byteLength) : new DataView(new Uint8Array(buff).buffer));
  }
};
Typr._lctf = {};
Typr._lctf.parse = function(data, offset, length, font, subt) {
  var bin = Typr._bin;
  var obj = {};
  var offset0 = offset;
  bin.readFixed(data, offset);
  offset += 4;
  var offScriptList = bin.readUshort(data, offset);
  offset += 2;
  var offFeatureList = bin.readUshort(data, offset);
  offset += 2;
  var offLookupList = bin.readUshort(data, offset);
  offset += 2;
  obj.scriptList = Typr._lctf.readScriptList(data, offset0 + offScriptList);
  obj.featureList = Typr._lctf.readFeatureList(data, offset0 + offFeatureList);
  obj.lookupList = Typr._lctf.readLookupList(data, offset0 + offLookupList, subt);
  return obj;
};
Typr._lctf.readLookupList = function(data, offset, subt) {
  var bin = Typr._bin;
  var offset0 = offset;
  var obj = [];
  var count = bin.readUshort(data, offset);
  offset += 2;
  for (var i = 0; i < count; i++) {
    var noff = bin.readUshort(data, offset);
    offset += 2;
    var lut = Typr._lctf.readLookupTable(data, offset0 + noff, subt);
    obj.push(lut);
  }
  return obj;
};
Typr._lctf.readLookupTable = function(data, offset, subt) {
  var bin = Typr._bin;
  var offset0 = offset;
  var obj = { tabs: [] };
  obj.ltype = bin.readUshort(data, offset);
  offset += 2;
  obj.flag = bin.readUshort(data, offset);
  offset += 2;
  var cnt = bin.readUshort(data, offset);
  offset += 2;
  var ltype = obj.ltype;
  for (var i = 0; i < cnt; i++) {
    var noff = bin.readUshort(data, offset);
    offset += 2;
    var tab = subt(data, ltype, offset0 + noff, obj);
    obj.tabs.push(tab);
  }
  return obj;
};
Typr._lctf.numOfOnes = function(n) {
  var num = 0;
  for (var i = 0; i < 32; i++)
    if ((n >>> i & 1) != 0)
      num++;
  return num;
};
Typr._lctf.readClassDef = function(data, offset) {
  var bin = Typr._bin;
  var obj = [];
  var format = bin.readUshort(data, offset);
  offset += 2;
  if (format == 1) {
    var startGlyph = bin.readUshort(data, offset);
    offset += 2;
    var glyphCount = bin.readUshort(data, offset);
    offset += 2;
    for (var i = 0; i < glyphCount; i++) {
      obj.push(startGlyph + i);
      obj.push(startGlyph + i);
      obj.push(bin.readUshort(data, offset));
      offset += 2;
    }
  }
  if (format == 2) {
    var count = bin.readUshort(data, offset);
    offset += 2;
    for (var i = 0; i < count; i++) {
      obj.push(bin.readUshort(data, offset));
      offset += 2;
      obj.push(bin.readUshort(data, offset));
      offset += 2;
      obj.push(bin.readUshort(data, offset));
      offset += 2;
    }
  }
  return obj;
};
Typr._lctf.getInterval = function(tab, val) {
  for (var i = 0; i < tab.length; i += 3) {
    var start = tab[i], end = tab[i + 1];
    tab[i + 2];
    if (start <= val && val <= end)
      return i;
  }
  return -1;
};
Typr._lctf.readCoverage = function(data, offset) {
  var bin = Typr._bin;
  var cvg = {};
  cvg.fmt = bin.readUshort(data, offset);
  offset += 2;
  var count = bin.readUshort(data, offset);
  offset += 2;
  if (cvg.fmt == 1)
    cvg.tab = bin.readUshorts(data, offset, count);
  if (cvg.fmt == 2)
    cvg.tab = bin.readUshorts(data, offset, count * 3);
  return cvg;
};
Typr._lctf.coverageIndex = function(cvg, val) {
  var tab = cvg.tab;
  if (cvg.fmt == 1)
    return tab.indexOf(val);
  if (cvg.fmt == 2) {
    var ind = Typr._lctf.getInterval(tab, val);
    if (ind != -1)
      return tab[ind + 2] + (val - tab[ind]);
  }
  return -1;
};
Typr._lctf.readFeatureList = function(data, offset) {
  var bin = Typr._bin;
  var offset0 = offset;
  var obj = [];
  var count = bin.readUshort(data, offset);
  offset += 2;
  for (var i = 0; i < count; i++) {
    var tag = bin.readASCII(data, offset, 4);
    offset += 4;
    var noff = bin.readUshort(data, offset);
    offset += 2;
    var feat = Typr._lctf.readFeatureTable(data, offset0 + noff);
    feat.tag = tag.trim();
    obj.push(feat);
  }
  return obj;
};
Typr._lctf.readFeatureTable = function(data, offset) {
  var bin = Typr._bin;
  var offset0 = offset;
  var feat = {};
  var featureParams = bin.readUshort(data, offset);
  offset += 2;
  if (featureParams > 0) {
    feat.featureParams = offset0 + featureParams;
  }
  var lookupCount = bin.readUshort(data, offset);
  offset += 2;
  feat.tab = [];
  for (var i = 0; i < lookupCount; i++)
    feat.tab.push(bin.readUshort(data, offset + 2 * i));
  return feat;
};
Typr._lctf.readScriptList = function(data, offset) {
  var bin = Typr._bin;
  var offset0 = offset;
  var obj = {};
  var count = bin.readUshort(data, offset);
  offset += 2;
  for (var i = 0; i < count; i++) {
    var tag = bin.readASCII(data, offset, 4);
    offset += 4;
    var noff = bin.readUshort(data, offset);
    offset += 2;
    obj[tag.trim()] = Typr._lctf.readScriptTable(data, offset0 + noff);
  }
  return obj;
};
Typr._lctf.readScriptTable = function(data, offset) {
  var bin = Typr._bin;
  var offset0 = offset;
  var obj = {};
  var defLangSysOff = bin.readUshort(data, offset);
  offset += 2;
  if (defLangSysOff > 0) {
    obj["default"] = Typr._lctf.readLangSysTable(data, offset0 + defLangSysOff);
  }
  var langSysCount = bin.readUshort(data, offset);
  offset += 2;
  for (var i = 0; i < langSysCount; i++) {
    var tag = bin.readASCII(data, offset, 4);
    offset += 4;
    var langSysOff = bin.readUshort(data, offset);
    offset += 2;
    obj[tag.trim()] = Typr._lctf.readLangSysTable(data, offset0 + langSysOff);
  }
  return obj;
};
Typr._lctf.readLangSysTable = function(data, offset) {
  var bin = Typr._bin;
  var obj = {};
  bin.readUshort(data, offset);
  offset += 2;
  obj.reqFeature = bin.readUshort(data, offset);
  offset += 2;
  var featureCount = bin.readUshort(data, offset);
  offset += 2;
  obj.features = bin.readUshorts(data, offset, featureCount);
  return obj;
};
Typr.CFF = {};
Typr.CFF.parse = function(data, offset, length) {
  var bin = Typr._bin;
  data = new Uint8Array(data.buffer, offset, length);
  offset = 0;
  data[offset];
  offset++;
  data[offset];
  offset++;
  data[offset];
  offset++;
  data[offset];
  offset++;
  var ninds = [];
  offset = Typr.CFF.readIndex(data, offset, ninds);
  var names = [];
  for (var i = 0; i < ninds.length - 1; i++)
    names.push(bin.readASCII(data, offset + ninds[i], ninds[i + 1] - ninds[i]));
  offset += ninds[ninds.length - 1];
  var tdinds = [];
  offset = Typr.CFF.readIndex(data, offset, tdinds);
  var topDicts = [];
  for (var i = 0; i < tdinds.length - 1; i++)
    topDicts.push(Typr.CFF.readDict(data, offset + tdinds[i], offset + tdinds[i + 1]));
  offset += tdinds[tdinds.length - 1];
  var topdict = topDicts[0];
  var sinds = [];
  offset = Typr.CFF.readIndex(data, offset, sinds);
  var strings = [];
  for (var i = 0; i < sinds.length - 1; i++)
    strings.push(bin.readASCII(data, offset + sinds[i], sinds[i + 1] - sinds[i]));
  offset += sinds[sinds.length - 1];
  Typr.CFF.readSubrs(data, offset, topdict);
  if (topdict.CharStrings) {
    offset = topdict.CharStrings;
    var sinds = [];
    offset = Typr.CFF.readIndex(data, offset, sinds);
    var cstr = [];
    for (var i = 0; i < sinds.length - 1; i++)
      cstr.push(bin.readBytes(data, offset + sinds[i], sinds[i + 1] - sinds[i]));
    topdict.CharStrings = cstr;
  }
  if (topdict.ROS) {
    offset = topdict.FDArray;
    var fdind = [];
    offset = Typr.CFF.readIndex(data, offset, fdind);
    topdict.FDArray = [];
    for (var i = 0; i < fdind.length - 1; i++) {
      var dict = Typr.CFF.readDict(data, offset + fdind[i], offset + fdind[i + 1]);
      Typr.CFF._readFDict(data, dict, strings);
      topdict.FDArray.push(dict);
    }
    offset += fdind[fdind.length - 1];
    offset = topdict.FDSelect;
    topdict.FDSelect = [];
    var fmt = data[offset];
    offset++;
    if (fmt == 3) {
      var rns = bin.readUshort(data, offset);
      offset += 2;
      for (var i = 0; i < rns + 1; i++) {
        topdict.FDSelect.push(bin.readUshort(data, offset), data[offset + 2]);
        offset += 3;
      }
    } else
      throw fmt;
  }
  if (topdict.Encoding)
    topdict.Encoding = Typr.CFF.readEncoding(data, topdict.Encoding, topdict.CharStrings.length);
  if (topdict.charset)
    topdict.charset = Typr.CFF.readCharset(data, topdict.charset, topdict.CharStrings.length);
  Typr.CFF._readFDict(data, topdict, strings);
  return topdict;
};
Typr.CFF._readFDict = function(data, dict, ss) {
  var offset;
  if (dict.Private) {
    offset = dict.Private[1];
    dict.Private = Typr.CFF.readDict(data, offset, offset + dict.Private[0]);
    if (dict.Private.Subrs)
      Typr.CFF.readSubrs(data, offset + dict.Private.Subrs, dict.Private);
  }
  for (var p in dict)
    if (["FamilyName", "FontName", "FullName", "Notice", "version", "Copyright"].indexOf(p) != -1)
      dict[p] = ss[dict[p] - 426 + 35];
};
Typr.CFF.readSubrs = function(data, offset, obj) {
  var bin = Typr._bin;
  var gsubinds = [];
  offset = Typr.CFF.readIndex(data, offset, gsubinds);
  var bias, nSubrs = gsubinds.length;
  if (nSubrs < 1240)
    bias = 107;
  else if (nSubrs < 33900)
    bias = 1131;
  else
    bias = 32768;
  obj.Bias = bias;
  obj.Subrs = [];
  for (var i = 0; i < gsubinds.length - 1; i++)
    obj.Subrs.push(bin.readBytes(data, offset + gsubinds[i], gsubinds[i + 1] - gsubinds[i]));
};
Typr.CFF.tableSE = [
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  2,
  3,
  4,
  5,
  6,
  7,
  8,
  9,
  10,
  11,
  12,
  13,
  14,
  15,
  16,
  17,
  18,
  19,
  20,
  21,
  22,
  23,
  24,
  25,
  26,
  27,
  28,
  29,
  30,
  31,
  32,
  33,
  34,
  35,
  36,
  37,
  38,
  39,
  40,
  41,
  42,
  43,
  44,
  45,
  46,
  47,
  48,
  49,
  50,
  51,
  52,
  53,
  54,
  55,
  56,
  57,
  58,
  59,
  60,
  61,
  62,
  63,
  64,
  65,
  66,
  67,
  68,
  69,
  70,
  71,
  72,
  73,
  74,
  75,
  76,
  77,
  78,
  79,
  80,
  81,
  82,
  83,
  84,
  85,
  86,
  87,
  88,
  89,
  90,
  91,
  92,
  93,
  94,
  95,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  96,
  97,
  98,
  99,
  100,
  101,
  102,
  103,
  104,
  105,
  106,
  107,
  108,
  109,
  110,
  0,
  111,
  112,
  113,
  114,
  0,
  115,
  116,
  117,
  118,
  119,
  120,
  121,
  122,
  0,
  123,
  0,
  124,
  125,
  126,
  127,
  128,
  129,
  130,
  131,
  0,
  132,
  133,
  0,
  134,
  135,
  136,
  137,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  138,
  0,
  139,
  0,
  0,
  0,
  0,
  140,
  141,
  142,
  143,
  0,
  0,
  0,
  0,
  0,
  144,
  0,
  0,
  0,
  145,
  0,
  0,
  146,
  147,
  148,
  149,
  0,
  0,
  0,
  0
];
Typr.CFF.glyphByUnicode = function(cff, code) {
  for (var i = 0; i < cff.charset.length; i++)
    if (cff.charset[i] == code)
      return i;
  return -1;
};
Typr.CFF.glyphBySE = function(cff, charcode) {
  if (charcode < 0 || charcode > 255)
    return -1;
  return Typr.CFF.glyphByUnicode(cff, Typr.CFF.tableSE[charcode]);
};
Typr.CFF.readEncoding = function(data, offset, num) {
  Typr._bin;
  var array = [".notdef"];
  var format = data[offset];
  offset++;
  if (format == 0) {
    var nCodes = data[offset];
    offset++;
    for (var i = 0; i < nCodes; i++)
      array.push(data[offset + i]);
  } else
    throw "error: unknown encoding format: " + format;
  return array;
};
Typr.CFF.readCharset = function(data, offset, num) {
  var bin = Typr._bin;
  var charset = [".notdef"];
  var format = data[offset];
  offset++;
  if (format == 0) {
    for (var i = 0; i < num; i++) {
      var first = bin.readUshort(data, offset);
      offset += 2;
      charset.push(first);
    }
  } else if (format == 1 || format == 2) {
    while (charset.length < num) {
      var first = bin.readUshort(data, offset);
      offset += 2;
      var nLeft = 0;
      if (format == 1) {
        nLeft = data[offset];
        offset++;
      } else {
        nLeft = bin.readUshort(data, offset);
        offset += 2;
      }
      for (var i = 0; i <= nLeft; i++) {
        charset.push(first);
        first++;
      }
    }
  } else
    throw "error: format: " + format;
  return charset;
};
Typr.CFF.readIndex = function(data, offset, inds) {
  var bin = Typr._bin;
  var count = bin.readUshort(data, offset) + 1;
  offset += 2;
  var offsize = data[offset];
  offset++;
  if (offsize == 1)
    for (var i = 0; i < count; i++)
      inds.push(data[offset + i]);
  else if (offsize == 2)
    for (var i = 0; i < count; i++)
      inds.push(bin.readUshort(data, offset + i * 2));
  else if (offsize == 3)
    for (var i = 0; i < count; i++)
      inds.push(bin.readUint(data, offset + i * 3 - 1) & 16777215);
  else if (count != 1)
    throw "unsupported offset size: " + offsize + ", count: " + count;
  offset += count * offsize;
  return offset - 1;
};
Typr.CFF.getCharString = function(data, offset, o) {
  var bin = Typr._bin;
  var b0 = data[offset], b1 = data[offset + 1];
  data[offset + 2];
  data[offset + 3];
  data[offset + 4];
  var vs = 1;
  var op = null, val = null;
  if (b0 <= 20) {
    op = b0;
    vs = 1;
  }
  if (b0 == 12) {
    op = b0 * 100 + b1;
    vs = 2;
  }
  if (21 <= b0 && b0 <= 27) {
    op = b0;
    vs = 1;
  }
  if (b0 == 28) {
    val = bin.readShort(data, offset + 1);
    vs = 3;
  }
  if (29 <= b0 && b0 <= 31) {
    op = b0;
    vs = 1;
  }
  if (32 <= b0 && b0 <= 246) {
    val = b0 - 139;
    vs = 1;
  }
  if (247 <= b0 && b0 <= 250) {
    val = (b0 - 247) * 256 + b1 + 108;
    vs = 2;
  }
  if (251 <= b0 && b0 <= 254) {
    val = -(b0 - 251) * 256 - b1 - 108;
    vs = 2;
  }
  if (b0 == 255) {
    val = bin.readInt(data, offset + 1) / 65535;
    vs = 5;
  }
  o.val = val != null ? val : "o" + op;
  o.size = vs;
};
Typr.CFF.readCharString = function(data, offset, length) {
  var end = offset + length;
  var bin = Typr._bin;
  var arr = [];
  while (offset < end) {
    var b0 = data[offset], b1 = data[offset + 1];
    data[offset + 2];
    data[offset + 3];
    data[offset + 4];
    var vs = 1;
    var op = null, val = null;
    if (b0 <= 20) {
      op = b0;
      vs = 1;
    }
    if (b0 == 12) {
      op = b0 * 100 + b1;
      vs = 2;
    }
    if (b0 == 19 || b0 == 20) {
      op = b0;
      vs = 2;
    }
    if (21 <= b0 && b0 <= 27) {
      op = b0;
      vs = 1;
    }
    if (b0 == 28) {
      val = bin.readShort(data, offset + 1);
      vs = 3;
    }
    if (29 <= b0 && b0 <= 31) {
      op = b0;
      vs = 1;
    }
    if (32 <= b0 && b0 <= 246) {
      val = b0 - 139;
      vs = 1;
    }
    if (247 <= b0 && b0 <= 250) {
      val = (b0 - 247) * 256 + b1 + 108;
      vs = 2;
    }
    if (251 <= b0 && b0 <= 254) {
      val = -(b0 - 251) * 256 - b1 - 108;
      vs = 2;
    }
    if (b0 == 255) {
      val = bin.readInt(data, offset + 1) / 65535;
      vs = 5;
    }
    arr.push(val != null ? val : "o" + op);
    offset += vs;
  }
  return arr;
};
Typr.CFF.readDict = function(data, offset, end) {
  var bin = Typr._bin;
  var dict = {};
  var carr = [];
  while (offset < end) {
    var b0 = data[offset], b1 = data[offset + 1];
    data[offset + 2];
    data[offset + 3];
    data[offset + 4];
    var vs = 1;
    var key = null, val = null;
    if (b0 == 28) {
      val = bin.readShort(data, offset + 1);
      vs = 3;
    }
    if (b0 == 29) {
      val = bin.readInt(data, offset + 1);
      vs = 5;
    }
    if (32 <= b0 && b0 <= 246) {
      val = b0 - 139;
      vs = 1;
    }
    if (247 <= b0 && b0 <= 250) {
      val = (b0 - 247) * 256 + b1 + 108;
      vs = 2;
    }
    if (251 <= b0 && b0 <= 254) {
      val = -(b0 - 251) * 256 - b1 - 108;
      vs = 2;
    }
    if (b0 == 255) {
      val = bin.readInt(data, offset + 1) / 65535;
      vs = 5;
      throw "unknown number";
    }
    if (b0 == 30) {
      var nibs = [];
      vs = 1;
      while (true) {
        var b = data[offset + vs];
        vs++;
        var nib0 = b >> 4, nib1 = b & 15;
        if (nib0 != 15)
          nibs.push(nib0);
        if (nib1 != 15)
          nibs.push(nib1);
        if (nib1 == 15)
          break;
      }
      var s = "";
      var chars = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, ".", "e", "e-", "reserved", "-", "endOfNumber"];
      for (var i = 0; i < nibs.length; i++)
        s += chars[nibs[i]];
      val = parseFloat(s);
    }
    if (b0 <= 21) {
      var keys = [
        "version",
        "Notice",
        "FullName",
        "FamilyName",
        "Weight",
        "FontBBox",
        "BlueValues",
        "OtherBlues",
        "FamilyBlues",
        "FamilyOtherBlues",
        "StdHW",
        "StdVW",
        "escape",
        "UniqueID",
        "XUID",
        "charset",
        "Encoding",
        "CharStrings",
        "Private",
        "Subrs",
        "defaultWidthX",
        "nominalWidthX"
      ];
      key = keys[b0];
      vs = 1;
      if (b0 == 12) {
        var keys = [
          "Copyright",
          "isFixedPitch",
          "ItalicAngle",
          "UnderlinePosition",
          "UnderlineThickness",
          "PaintType",
          "CharstringType",
          "FontMatrix",
          "StrokeWidth",
          "BlueScale",
          "BlueShift",
          "BlueFuzz",
          "StemSnapH",
          "StemSnapV",
          "ForceBold",
          0,
          0,
          "LanguageGroup",
          "ExpansionFactor",
          "initialRandomSeed",
          "SyntheticBase",
          "PostScript",
          "BaseFontName",
          "BaseFontBlend",
          0,
          0,
          0,
          0,
          0,
          0,
          "ROS",
          "CIDFontVersion",
          "CIDFontRevision",
          "CIDFontType",
          "CIDCount",
          "UIDBase",
          "FDArray",
          "FDSelect",
          "FontName"
        ];
        key = keys[b1];
        vs = 2;
      }
    }
    if (key != null) {
      dict[key] = carr.length == 1 ? carr[0] : carr;
      carr = [];
    } else
      carr.push(val);
    offset += vs;
  }
  return dict;
};
Typr.cmap = {};
Typr.cmap.parse = function(data, offset, length) {
  data = new Uint8Array(data.buffer, offset, length);
  offset = 0;
  var bin = Typr._bin;
  var obj = {};
  bin.readUshort(data, offset);
  offset += 2;
  var numTables = bin.readUshort(data, offset);
  offset += 2;
  var offs = [];
  obj.tables = [];
  for (var i = 0; i < numTables; i++) {
    var platformID = bin.readUshort(data, offset);
    offset += 2;
    var encodingID = bin.readUshort(data, offset);
    offset += 2;
    var noffset = bin.readUint(data, offset);
    offset += 4;
    var id = "p" + platformID + "e" + encodingID;
    var tind = offs.indexOf(noffset);
    if (tind == -1) {
      tind = obj.tables.length;
      var subt;
      offs.push(noffset);
      var format = bin.readUshort(data, noffset);
      if (format == 0)
        subt = Typr.cmap.parse0(data, noffset);
      else if (format == 4)
        subt = Typr.cmap.parse4(data, noffset);
      else if (format == 6)
        subt = Typr.cmap.parse6(data, noffset);
      else if (format == 12)
        subt = Typr.cmap.parse12(data, noffset);
      else
        console.warn("unknown format: " + format, platformID, encodingID, noffset);
      obj.tables.push(subt);
    }
    if (obj[id] != null)
      throw "multiple tables for one platform+encoding";
    obj[id] = tind;
  }
  return obj;
};
Typr.cmap.parse0 = function(data, offset) {
  var bin = Typr._bin;
  var obj = {};
  obj.format = bin.readUshort(data, offset);
  offset += 2;
  var len = bin.readUshort(data, offset);
  offset += 2;
  bin.readUshort(data, offset);
  offset += 2;
  obj.map = [];
  for (var i = 0; i < len - 6; i++)
    obj.map.push(data[offset + i]);
  return obj;
};
Typr.cmap.parse4 = function(data, offset) {
  var bin = Typr._bin;
  var offset0 = offset;
  var obj = {};
  obj.format = bin.readUshort(data, offset);
  offset += 2;
  var length = bin.readUshort(data, offset);
  offset += 2;
  bin.readUshort(data, offset);
  offset += 2;
  var segCountX2 = bin.readUshort(data, offset);
  offset += 2;
  var segCount = segCountX2 / 2;
  obj.searchRange = bin.readUshort(data, offset);
  offset += 2;
  obj.entrySelector = bin.readUshort(data, offset);
  offset += 2;
  obj.rangeShift = bin.readUshort(data, offset);
  offset += 2;
  obj.endCount = bin.readUshorts(data, offset, segCount);
  offset += segCount * 2;
  offset += 2;
  obj.startCount = bin.readUshorts(data, offset, segCount);
  offset += segCount * 2;
  obj.idDelta = [];
  for (var i = 0; i < segCount; i++) {
    obj.idDelta.push(bin.readShort(data, offset));
    offset += 2;
  }
  obj.idRangeOffset = bin.readUshorts(data, offset, segCount);
  offset += segCount * 2;
  obj.glyphIdArray = [];
  while (offset < offset0 + length) {
    obj.glyphIdArray.push(bin.readUshort(data, offset));
    offset += 2;
  }
  return obj;
};
Typr.cmap.parse6 = function(data, offset) {
  var bin = Typr._bin;
  var obj = {};
  obj.format = bin.readUshort(data, offset);
  offset += 2;
  bin.readUshort(data, offset);
  offset += 2;
  bin.readUshort(data, offset);
  offset += 2;
  obj.firstCode = bin.readUshort(data, offset);
  offset += 2;
  var entryCount = bin.readUshort(data, offset);
  offset += 2;
  obj.glyphIdArray = [];
  for (var i = 0; i < entryCount; i++) {
    obj.glyphIdArray.push(bin.readUshort(data, offset));
    offset += 2;
  }
  return obj;
};
Typr.cmap.parse12 = function(data, offset) {
  var bin = Typr._bin;
  var obj = {};
  obj.format = bin.readUshort(data, offset);
  offset += 2;
  offset += 2;
  bin.readUint(data, offset);
  offset += 4;
  bin.readUint(data, offset);
  offset += 4;
  var nGroups = bin.readUint(data, offset);
  offset += 4;
  obj.groups = [];
  for (var i = 0; i < nGroups; i++) {
    var off = offset + i * 12;
    var startCharCode = bin.readUint(data, off + 0);
    var endCharCode = bin.readUint(data, off + 4);
    var startGlyphID = bin.readUint(data, off + 8);
    obj.groups.push([startCharCode, endCharCode, startGlyphID]);
  }
  return obj;
};
Typr.glyf = {};
Typr.glyf.parse = function(data, offset, length, font) {
  var obj = [];
  for (var g = 0; g < font.maxp.numGlyphs; g++)
    obj.push(null);
  return obj;
};
Typr.glyf._parseGlyf = function(font, g) {
  var bin = Typr._bin;
  var data = font._data;
  var offset = Typr._tabOffset(data, "glyf", font._offset) + font.loca[g];
  if (font.loca[g] == font.loca[g + 1])
    return null;
  var gl = {};
  gl.noc = bin.readShort(data, offset);
  offset += 2;
  gl.xMin = bin.readShort(data, offset);
  offset += 2;
  gl.yMin = bin.readShort(data, offset);
  offset += 2;
  gl.xMax = bin.readShort(data, offset);
  offset += 2;
  gl.yMax = bin.readShort(data, offset);
  offset += 2;
  if (gl.xMin >= gl.xMax || gl.yMin >= gl.yMax)
    return null;
  if (gl.noc > 0) {
    gl.endPts = [];
    for (var i = 0; i < gl.noc; i++) {
      gl.endPts.push(bin.readUshort(data, offset));
      offset += 2;
    }
    var instructionLength = bin.readUshort(data, offset);
    offset += 2;
    if (data.length - offset < instructionLength)
      return null;
    gl.instructions = bin.readBytes(data, offset, instructionLength);
    offset += instructionLength;
    var crdnum = gl.endPts[gl.noc - 1] + 1;
    gl.flags = [];
    for (var i = 0; i < crdnum; i++) {
      var flag = data[offset];
      offset++;
      gl.flags.push(flag);
      if ((flag & 8) != 0) {
        var rep = data[offset];
        offset++;
        for (var j = 0; j < rep; j++) {
          gl.flags.push(flag);
          i++;
        }
      }
    }
    gl.xs = [];
    for (var i = 0; i < crdnum; i++) {
      var i8 = (gl.flags[i] & 2) != 0, same = (gl.flags[i] & 16) != 0;
      if (i8) {
        gl.xs.push(same ? data[offset] : -data[offset]);
        offset++;
      } else {
        if (same)
          gl.xs.push(0);
        else {
          gl.xs.push(bin.readShort(data, offset));
          offset += 2;
        }
      }
    }
    gl.ys = [];
    for (var i = 0; i < crdnum; i++) {
      var i8 = (gl.flags[i] & 4) != 0, same = (gl.flags[i] & 32) != 0;
      if (i8) {
        gl.ys.push(same ? data[offset] : -data[offset]);
        offset++;
      } else {
        if (same)
          gl.ys.push(0);
        else {
          gl.ys.push(bin.readShort(data, offset));
          offset += 2;
        }
      }
    }
    var x = 0, y = 0;
    for (var i = 0; i < crdnum; i++) {
      x += gl.xs[i];
      y += gl.ys[i];
      gl.xs[i] = x;
      gl.ys[i] = y;
    }
  } else {
    var ARG_1_AND_2_ARE_WORDS = 1 << 0;
    var ARGS_ARE_XY_VALUES = 1 << 1;
    var WE_HAVE_A_SCALE = 1 << 3;
    var MORE_COMPONENTS = 1 << 5;
    var WE_HAVE_AN_X_AND_Y_SCALE = 1 << 6;
    var WE_HAVE_A_TWO_BY_TWO = 1 << 7;
    var WE_HAVE_INSTRUCTIONS = 1 << 8;
    gl.parts = [];
    var flags;
    do {
      flags = bin.readUshort(data, offset);
      offset += 2;
      var part = { m: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }, p1: -1, p2: -1 };
      gl.parts.push(part);
      part.glyphIndex = bin.readUshort(data, offset);
      offset += 2;
      if (flags & ARG_1_AND_2_ARE_WORDS) {
        var arg1 = bin.readShort(data, offset);
        offset += 2;
        var arg2 = bin.readShort(data, offset);
        offset += 2;
      } else {
        var arg1 = bin.readInt8(data, offset);
        offset++;
        var arg2 = bin.readInt8(data, offset);
        offset++;
      }
      if (flags & ARGS_ARE_XY_VALUES) {
        part.m.tx = arg1;
        part.m.ty = arg2;
      } else {
        part.p1 = arg1;
        part.p2 = arg2;
      }
      if (flags & WE_HAVE_A_SCALE) {
        part.m.a = part.m.d = bin.readF2dot14(data, offset);
        offset += 2;
      } else if (flags & WE_HAVE_AN_X_AND_Y_SCALE) {
        part.m.a = bin.readF2dot14(data, offset);
        offset += 2;
        part.m.d = bin.readF2dot14(data, offset);
        offset += 2;
      } else if (flags & WE_HAVE_A_TWO_BY_TWO) {
        part.m.a = bin.readF2dot14(data, offset);
        offset += 2;
        part.m.b = bin.readF2dot14(data, offset);
        offset += 2;
        part.m.c = bin.readF2dot14(data, offset);
        offset += 2;
        part.m.d = bin.readF2dot14(data, offset);
        offset += 2;
      }
    } while (flags & MORE_COMPONENTS);
    if (flags & WE_HAVE_INSTRUCTIONS) {
      var numInstr = bin.readUshort(data, offset);
      offset += 2;
      gl.instr = [];
      for (var i = 0; i < numInstr; i++) {
        gl.instr.push(data[offset]);
        offset++;
      }
    }
  }
  return gl;
};
Typr.GPOS = {};
Typr.GPOS.parse = function(data, offset, length, font) {
  return Typr._lctf.parse(data, offset, length, font, Typr.GPOS.subt);
};
Typr.GPOS.subt = function(data, ltype, offset, ltable) {
  var bin = Typr._bin, offset0 = offset, tab = {};
  tab.fmt = bin.readUshort(data, offset);
  offset += 2;
  if (ltype == 1 || ltype == 2 || ltype == 3 || ltype == 7 || ltype == 8 && tab.fmt <= 2) {
    var covOff = bin.readUshort(data, offset);
    offset += 2;
    tab.coverage = Typr._lctf.readCoverage(data, covOff + offset0);
  }
  if (ltype == 1 && tab.fmt == 1) {
    var valFmt1 = bin.readUshort(data, offset);
    offset += 2;
    var ones1 = Typr._lctf.numOfOnes(valFmt1);
    if (valFmt1 != 0)
      tab.pos = Typr.GPOS.readValueRecord(data, offset, valFmt1);
  } else if (ltype == 2 && tab.fmt >= 1 && tab.fmt <= 2) {
    var valFmt1 = bin.readUshort(data, offset);
    offset += 2;
    var valFmt2 = bin.readUshort(data, offset);
    offset += 2;
    var ones1 = Typr._lctf.numOfOnes(valFmt1);
    var ones2 = Typr._lctf.numOfOnes(valFmt2);
    if (tab.fmt == 1) {
      tab.pairsets = [];
      var psc = bin.readUshort(data, offset);
      offset += 2;
      for (var i = 0; i < psc; i++) {
        var psoff = offset0 + bin.readUshort(data, offset);
        offset += 2;
        var pvc = bin.readUshort(data, psoff);
        psoff += 2;
        var arr = [];
        for (var j = 0; j < pvc; j++) {
          var gid2 = bin.readUshort(data, psoff);
          psoff += 2;
          var value1, value2;
          if (valFmt1 != 0) {
            value1 = Typr.GPOS.readValueRecord(data, psoff, valFmt1);
            psoff += ones1 * 2;
          }
          if (valFmt2 != 0) {
            value2 = Typr.GPOS.readValueRecord(data, psoff, valFmt2);
            psoff += ones2 * 2;
          }
          arr.push({ gid2, val1: value1, val2: value2 });
        }
        tab.pairsets.push(arr);
      }
    }
    if (tab.fmt == 2) {
      var classDef1 = bin.readUshort(data, offset);
      offset += 2;
      var classDef2 = bin.readUshort(data, offset);
      offset += 2;
      var class1Count = bin.readUshort(data, offset);
      offset += 2;
      var class2Count = bin.readUshort(data, offset);
      offset += 2;
      tab.classDef1 = Typr._lctf.readClassDef(data, offset0 + classDef1);
      tab.classDef2 = Typr._lctf.readClassDef(data, offset0 + classDef2);
      tab.matrix = [];
      for (var i = 0; i < class1Count; i++) {
        var row = [];
        for (var j = 0; j < class2Count; j++) {
          var value1 = null, value2 = null;
          if (valFmt1 != 0) {
            value1 = Typr.GPOS.readValueRecord(data, offset, valFmt1);
            offset += ones1 * 2;
          }
          if (valFmt2 != 0) {
            value2 = Typr.GPOS.readValueRecord(data, offset, valFmt2);
            offset += ones2 * 2;
          }
          row.push({ val1: value1, val2: value2 });
        }
        tab.matrix.push(row);
      }
    }
  } else if (ltype == 9 && tab.fmt == 1) {
    var extType = bin.readUshort(data, offset);
    offset += 2;
    var extOffset = bin.readUint(data, offset);
    offset += 4;
    if (ltable.ltype == 9) {
      ltable.ltype = extType;
    } else if (ltable.ltype != extType) {
      throw "invalid extension substitution";
    }
    return Typr.GPOS.subt(data, ltable.ltype, offset0 + extOffset);
  } else
    console.warn("unsupported GPOS table LookupType", ltype, "format", tab.fmt);
  return tab;
};
Typr.GPOS.readValueRecord = function(data, offset, valFmt) {
  var bin = Typr._bin;
  var arr = [];
  arr.push(valFmt & 1 ? bin.readShort(data, offset) : 0);
  offset += valFmt & 1 ? 2 : 0;
  arr.push(valFmt & 2 ? bin.readShort(data, offset) : 0);
  offset += valFmt & 2 ? 2 : 0;
  arr.push(valFmt & 4 ? bin.readShort(data, offset) : 0);
  offset += valFmt & 4 ? 2 : 0;
  arr.push(valFmt & 8 ? bin.readShort(data, offset) : 0);
  offset += valFmt & 8 ? 2 : 0;
  return arr;
};
Typr.GSUB = {};
Typr.GSUB.parse = function(data, offset, length, font) {
  return Typr._lctf.parse(data, offset, length, font, Typr.GSUB.subt);
};
Typr.GSUB.subt = function(data, ltype, offset, ltable) {
  var bin = Typr._bin, offset0 = offset, tab = {};
  tab.fmt = bin.readUshort(data, offset);
  offset += 2;
  if (ltype != 1 && ltype != 4 && ltype != 5 && ltype != 6)
    return null;
  if (ltype == 1 || ltype == 4 || ltype == 5 && tab.fmt <= 2 || ltype == 6 && tab.fmt <= 2) {
    var covOff = bin.readUshort(data, offset);
    offset += 2;
    tab.coverage = Typr._lctf.readCoverage(data, offset0 + covOff);
  }
  if (ltype == 1 && tab.fmt >= 1 && tab.fmt <= 2) {
    if (tab.fmt == 1) {
      tab.delta = bin.readShort(data, offset);
      offset += 2;
    } else if (tab.fmt == 2) {
      var cnt = bin.readUshort(data, offset);
      offset += 2;
      tab.newg = bin.readUshorts(data, offset, cnt);
      offset += tab.newg.length * 2;
    }
  } else if (ltype == 4) {
    tab.vals = [];
    var cnt = bin.readUshort(data, offset);
    offset += 2;
    for (var i = 0; i < cnt; i++) {
      var loff = bin.readUshort(data, offset);
      offset += 2;
      tab.vals.push(Typr.GSUB.readLigatureSet(data, offset0 + loff));
    }
  } else if (ltype == 5 && tab.fmt == 2) {
    if (tab.fmt == 2) {
      var cDefOffset = bin.readUshort(data, offset);
      offset += 2;
      tab.cDef = Typr._lctf.readClassDef(data, offset0 + cDefOffset);
      tab.scset = [];
      var subClassSetCount = bin.readUshort(data, offset);
      offset += 2;
      for (var i = 0; i < subClassSetCount; i++) {
        var scsOff = bin.readUshort(data, offset);
        offset += 2;
        tab.scset.push(scsOff == 0 ? null : Typr.GSUB.readSubClassSet(data, offset0 + scsOff));
      }
    }
  } else if (ltype == 6 && tab.fmt == 3) {
    if (tab.fmt == 3) {
      for (var i = 0; i < 3; i++) {
        var cnt = bin.readUshort(data, offset);
        offset += 2;
        var cvgs = [];
        for (var j = 0; j < cnt; j++)
          cvgs.push(Typr._lctf.readCoverage(data, offset0 + bin.readUshort(data, offset + j * 2)));
        offset += cnt * 2;
        if (i == 0)
          tab.backCvg = cvgs;
        if (i == 1)
          tab.inptCvg = cvgs;
        if (i == 2)
          tab.ahedCvg = cvgs;
      }
      var cnt = bin.readUshort(data, offset);
      offset += 2;
      tab.lookupRec = Typr.GSUB.readSubstLookupRecords(data, offset, cnt);
    }
  } else if (ltype == 7 && tab.fmt == 1) {
    var extType = bin.readUshort(data, offset);
    offset += 2;
    var extOffset = bin.readUint(data, offset);
    offset += 4;
    if (ltable.ltype == 9) {
      ltable.ltype = extType;
    } else if (ltable.ltype != extType) {
      throw "invalid extension substitution";
    }
    return Typr.GSUB.subt(data, ltable.ltype, offset0 + extOffset);
  } else
    console.warn("unsupported GSUB table LookupType", ltype, "format", tab.fmt);
  return tab;
};
Typr.GSUB.readSubClassSet = function(data, offset) {
  var rUs = Typr._bin.readUshort, offset0 = offset, lset = [];
  var cnt = rUs(data, offset);
  offset += 2;
  for (var i = 0; i < cnt; i++) {
    var loff = rUs(data, offset);
    offset += 2;
    lset.push(Typr.GSUB.readSubClassRule(data, offset0 + loff));
  }
  return lset;
};
Typr.GSUB.readSubClassRule = function(data, offset) {
  var rUs = Typr._bin.readUshort, rule = {};
  var gcount = rUs(data, offset);
  offset += 2;
  var scount = rUs(data, offset);
  offset += 2;
  rule.input = [];
  for (var i = 0; i < gcount - 1; i++) {
    rule.input.push(rUs(data, offset));
    offset += 2;
  }
  rule.substLookupRecords = Typr.GSUB.readSubstLookupRecords(data, offset, scount);
  return rule;
};
Typr.GSUB.readSubstLookupRecords = function(data, offset, cnt) {
  var rUs = Typr._bin.readUshort;
  var out = [];
  for (var i = 0; i < cnt; i++) {
    out.push(rUs(data, offset), rUs(data, offset + 2));
    offset += 4;
  }
  return out;
};
Typr.GSUB.readChainSubClassSet = function(data, offset) {
  var bin = Typr._bin, offset0 = offset, lset = [];
  var cnt = bin.readUshort(data, offset);
  offset += 2;
  for (var i = 0; i < cnt; i++) {
    var loff = bin.readUshort(data, offset);
    offset += 2;
    lset.push(Typr.GSUB.readChainSubClassRule(data, offset0 + loff));
  }
  return lset;
};
Typr.GSUB.readChainSubClassRule = function(data, offset) {
  var bin = Typr._bin, rule = {};
  var pps = ["backtrack", "input", "lookahead"];
  for (var pi = 0; pi < pps.length; pi++) {
    var cnt = bin.readUshort(data, offset);
    offset += 2;
    if (pi == 1)
      cnt--;
    rule[pps[pi]] = bin.readUshorts(data, offset, cnt);
    offset += rule[pps[pi]].length * 2;
  }
  var cnt = bin.readUshort(data, offset);
  offset += 2;
  rule.subst = bin.readUshorts(data, offset, cnt * 2);
  offset += rule.subst.length * 2;
  return rule;
};
Typr.GSUB.readLigatureSet = function(data, offset) {
  var bin = Typr._bin, offset0 = offset, lset = [];
  var lcnt = bin.readUshort(data, offset);
  offset += 2;
  for (var j = 0; j < lcnt; j++) {
    var loff = bin.readUshort(data, offset);
    offset += 2;
    lset.push(Typr.GSUB.readLigature(data, offset0 + loff));
  }
  return lset;
};
Typr.GSUB.readLigature = function(data, offset) {
  var bin = Typr._bin, lig = { chain: [] };
  lig.nglyph = bin.readUshort(data, offset);
  offset += 2;
  var ccnt = bin.readUshort(data, offset);
  offset += 2;
  for (var k = 0; k < ccnt - 1; k++) {
    lig.chain.push(bin.readUshort(data, offset));
    offset += 2;
  }
  return lig;
};
Typr.head = {};
Typr.head.parse = function(data, offset, length) {
  var bin = Typr._bin;
  var obj = {};
  bin.readFixed(data, offset);
  offset += 4;
  obj.fontRevision = bin.readFixed(data, offset);
  offset += 4;
  bin.readUint(data, offset);
  offset += 4;
  bin.readUint(data, offset);
  offset += 4;
  obj.flags = bin.readUshort(data, offset);
  offset += 2;
  obj.unitsPerEm = bin.readUshort(data, offset);
  offset += 2;
  obj.created = bin.readUint64(data, offset);
  offset += 8;
  obj.modified = bin.readUint64(data, offset);
  offset += 8;
  obj.xMin = bin.readShort(data, offset);
  offset += 2;
  obj.yMin = bin.readShort(data, offset);
  offset += 2;
  obj.xMax = bin.readShort(data, offset);
  offset += 2;
  obj.yMax = bin.readShort(data, offset);
  offset += 2;
  obj.macStyle = bin.readUshort(data, offset);
  offset += 2;
  obj.lowestRecPPEM = bin.readUshort(data, offset);
  offset += 2;
  obj.fontDirectionHint = bin.readShort(data, offset);
  offset += 2;
  obj.indexToLocFormat = bin.readShort(data, offset);
  offset += 2;
  obj.glyphDataFormat = bin.readShort(data, offset);
  offset += 2;
  return obj;
};
Typr.hhea = {};
Typr.hhea.parse = function(data, offset, length) {
  var bin = Typr._bin;
  var obj = {};
  bin.readFixed(data, offset);
  offset += 4;
  obj.ascender = bin.readShort(data, offset);
  offset += 2;
  obj.descender = bin.readShort(data, offset);
  offset += 2;
  obj.lineGap = bin.readShort(data, offset);
  offset += 2;
  obj.advanceWidthMax = bin.readUshort(data, offset);
  offset += 2;
  obj.minLeftSideBearing = bin.readShort(data, offset);
  offset += 2;
  obj.minRightSideBearing = bin.readShort(data, offset);
  offset += 2;
  obj.xMaxExtent = bin.readShort(data, offset);
  offset += 2;
  obj.caretSlopeRise = bin.readShort(data, offset);
  offset += 2;
  obj.caretSlopeRun = bin.readShort(data, offset);
  offset += 2;
  obj.caretOffset = bin.readShort(data, offset);
  offset += 2;
  offset += 4 * 2;
  obj.metricDataFormat = bin.readShort(data, offset);
  offset += 2;
  obj.numberOfHMetrics = bin.readUshort(data, offset);
  offset += 2;
  return obj;
};
Typr.hmtx = {};
Typr.hmtx.parse = function(data, offset, length, font) {
  var bin = Typr._bin;
  var obj = {};
  obj.aWidth = [];
  obj.lsBearing = [];
  var aw = 0, lsb = 0;
  for (var i = 0; i < font.maxp.numGlyphs; i++) {
    if (i < font.hhea.numberOfHMetrics) {
      aw = bin.readUshort(data, offset);
      offset += 2;
      lsb = bin.readShort(data, offset);
      offset += 2;
    }
    obj.aWidth.push(aw);
    obj.lsBearing.push(lsb);
  }
  return obj;
};
Typr.kern = {};
Typr.kern.parse = function(data, offset, length, font) {
  var bin = Typr._bin;
  var version = bin.readUshort(data, offset);
  offset += 2;
  if (version == 1)
    return Typr.kern.parseV1(data, offset - 2, length, font);
  var nTables = bin.readUshort(data, offset);
  offset += 2;
  var map2 = { glyph1: [], rval: [] };
  for (var i = 0; i < nTables; i++) {
    offset += 2;
    var length = bin.readUshort(data, offset);
    offset += 2;
    var coverage = bin.readUshort(data, offset);
    offset += 2;
    var format = coverage >>> 8;
    format &= 15;
    if (format == 0)
      offset = Typr.kern.readFormat0(data, offset, map2);
    else
      throw "unknown kern table format: " + format;
  }
  return map2;
};
Typr.kern.parseV1 = function(data, offset, length, font) {
  var bin = Typr._bin;
  bin.readFixed(data, offset);
  offset += 4;
  var nTables = bin.readUint(data, offset);
  offset += 4;
  var map2 = { glyph1: [], rval: [] };
  for (var i = 0; i < nTables; i++) {
    bin.readUint(data, offset);
    offset += 4;
    var coverage = bin.readUshort(data, offset);
    offset += 2;
    bin.readUshort(data, offset);
    offset += 2;
    var format = coverage >>> 8;
    format &= 15;
    if (format == 0)
      offset = Typr.kern.readFormat0(data, offset, map2);
    else
      throw "unknown kern table format: " + format;
  }
  return map2;
};
Typr.kern.readFormat0 = function(data, offset, map2) {
  var bin = Typr._bin;
  var pleft = -1;
  var nPairs = bin.readUshort(data, offset);
  offset += 2;
  bin.readUshort(data, offset);
  offset += 2;
  bin.readUshort(data, offset);
  offset += 2;
  bin.readUshort(data, offset);
  offset += 2;
  for (var j = 0; j < nPairs; j++) {
    var left = bin.readUshort(data, offset);
    offset += 2;
    var right = bin.readUshort(data, offset);
    offset += 2;
    var value = bin.readShort(data, offset);
    offset += 2;
    if (left != pleft) {
      map2.glyph1.push(left);
      map2.rval.push({ glyph2: [], vals: [] });
    }
    var rval = map2.rval[map2.rval.length - 1];
    rval.glyph2.push(right);
    rval.vals.push(value);
    pleft = left;
  }
  return offset;
};
Typr.loca = {};
Typr.loca.parse = function(data, offset, length, font) {
  var bin = Typr._bin;
  var obj = [];
  var ver = font.head.indexToLocFormat;
  var len = font.maxp.numGlyphs + 1;
  if (ver == 0)
    for (var i = 0; i < len; i++)
      obj.push(bin.readUshort(data, offset + (i << 1)) << 1);
  if (ver == 1)
    for (var i = 0; i < len; i++)
      obj.push(bin.readUint(data, offset + (i << 2)));
  return obj;
};
Typr.maxp = {};
Typr.maxp.parse = function(data, offset, length) {
  var bin = Typr._bin;
  var obj = {};
  var ver = bin.readUint(data, offset);
  offset += 4;
  obj.numGlyphs = bin.readUshort(data, offset);
  offset += 2;
  if (ver == 65536) {
    obj.maxPoints = bin.readUshort(data, offset);
    offset += 2;
    obj.maxContours = bin.readUshort(data, offset);
    offset += 2;
    obj.maxCompositePoints = bin.readUshort(data, offset);
    offset += 2;
    obj.maxCompositeContours = bin.readUshort(data, offset);
    offset += 2;
    obj.maxZones = bin.readUshort(data, offset);
    offset += 2;
    obj.maxTwilightPoints = bin.readUshort(data, offset);
    offset += 2;
    obj.maxStorage = bin.readUshort(data, offset);
    offset += 2;
    obj.maxFunctionDefs = bin.readUshort(data, offset);
    offset += 2;
    obj.maxInstructionDefs = bin.readUshort(data, offset);
    offset += 2;
    obj.maxStackElements = bin.readUshort(data, offset);
    offset += 2;
    obj.maxSizeOfInstructions = bin.readUshort(data, offset);
    offset += 2;
    obj.maxComponentElements = bin.readUshort(data, offset);
    offset += 2;
    obj.maxComponentDepth = bin.readUshort(data, offset);
    offset += 2;
  }
  return obj;
};
Typr.name = {};
Typr.name.parse = function(data, offset, length) {
  var bin = Typr._bin;
  var obj = {};
  bin.readUshort(data, offset);
  offset += 2;
  var count = bin.readUshort(data, offset);
  offset += 2;
  bin.readUshort(data, offset);
  offset += 2;
  var names = [
    "copyright",
    "fontFamily",
    "fontSubfamily",
    "ID",
    "fullName",
    "version",
    "postScriptName",
    "trademark",
    "manufacturer",
    "designer",
    "description",
    "urlVendor",
    "urlDesigner",
    "licence",
    "licenceURL",
    "---",
    "typoFamilyName",
    "typoSubfamilyName",
    "compatibleFull",
    "sampleText",
    "postScriptCID",
    "wwsFamilyName",
    "wwsSubfamilyName",
    "lightPalette",
    "darkPalette"
  ];
  var offset0 = offset;
  for (var i = 0; i < count; i++) {
    var platformID = bin.readUshort(data, offset);
    offset += 2;
    var encodingID = bin.readUshort(data, offset);
    offset += 2;
    var languageID = bin.readUshort(data, offset);
    offset += 2;
    var nameID = bin.readUshort(data, offset);
    offset += 2;
    var slen = bin.readUshort(data, offset);
    offset += 2;
    var noffset = bin.readUshort(data, offset);
    offset += 2;
    var cname = names[nameID];
    var soff = offset0 + count * 12 + noffset;
    var str;
    if (platformID == 0)
      str = bin.readUnicode(data, soff, slen / 2);
    else if (platformID == 3 && encodingID == 0)
      str = bin.readUnicode(data, soff, slen / 2);
    else if (encodingID == 0)
      str = bin.readASCII(data, soff, slen);
    else if (encodingID == 1)
      str = bin.readUnicode(data, soff, slen / 2);
    else if (encodingID == 3)
      str = bin.readUnicode(data, soff, slen / 2);
    else if (platformID == 1) {
      str = bin.readASCII(data, soff, slen);
      console.warn("reading unknown MAC encoding " + encodingID + " as ASCII");
    } else
      throw "unknown encoding " + encodingID + ", platformID: " + platformID;
    var tid = "p" + platformID + "," + languageID.toString(16);
    if (obj[tid] == null)
      obj[tid] = {};
    obj[tid][cname !== void 0 ? cname : nameID] = str;
    obj[tid]._lang = languageID;
  }
  for (var p in obj)
    if (obj[p].postScriptName != null && obj[p]._lang == 1033)
      return obj[p];
  for (var p in obj)
    if (obj[p].postScriptName != null && obj[p]._lang == 0)
      return obj[p];
  for (var p in obj)
    if (obj[p].postScriptName != null && obj[p]._lang == 3084)
      return obj[p];
  for (var p in obj)
    if (obj[p].postScriptName != null)
      return obj[p];
  var tname;
  for (var p in obj) {
    tname = p;
    break;
  }
  console.warn("returning name table with languageID " + obj[tname]._lang);
  return obj[tname];
};
Typr["OS/2"] = {};
Typr["OS/2"].parse = function(data, offset, length) {
  var bin = Typr._bin;
  var ver = bin.readUshort(data, offset);
  offset += 2;
  var obj = {};
  if (ver == 0)
    Typr["OS/2"].version0(data, offset, obj);
  else if (ver == 1)
    Typr["OS/2"].version1(data, offset, obj);
  else if (ver == 2 || ver == 3 || ver == 4)
    Typr["OS/2"].version2(data, offset, obj);
  else if (ver == 5)
    Typr["OS/2"].version5(data, offset, obj);
  else
    throw "unknown OS/2 table version: " + ver;
  return obj;
};
Typr["OS/2"].version0 = function(data, offset, obj) {
  var bin = Typr._bin;
  obj.xAvgCharWidth = bin.readShort(data, offset);
  offset += 2;
  obj.usWeightClass = bin.readUshort(data, offset);
  offset += 2;
  obj.usWidthClass = bin.readUshort(data, offset);
  offset += 2;
  obj.fsType = bin.readUshort(data, offset);
  offset += 2;
  obj.ySubscriptXSize = bin.readShort(data, offset);
  offset += 2;
  obj.ySubscriptYSize = bin.readShort(data, offset);
  offset += 2;
  obj.ySubscriptXOffset = bin.readShort(data, offset);
  offset += 2;
  obj.ySubscriptYOffset = bin.readShort(data, offset);
  offset += 2;
  obj.ySuperscriptXSize = bin.readShort(data, offset);
  offset += 2;
  obj.ySuperscriptYSize = bin.readShort(data, offset);
  offset += 2;
  obj.ySuperscriptXOffset = bin.readShort(data, offset);
  offset += 2;
  obj.ySuperscriptYOffset = bin.readShort(data, offset);
  offset += 2;
  obj.yStrikeoutSize = bin.readShort(data, offset);
  offset += 2;
  obj.yStrikeoutPosition = bin.readShort(data, offset);
  offset += 2;
  obj.sFamilyClass = bin.readShort(data, offset);
  offset += 2;
  obj.panose = bin.readBytes(data, offset, 10);
  offset += 10;
  obj.ulUnicodeRange1 = bin.readUint(data, offset);
  offset += 4;
  obj.ulUnicodeRange2 = bin.readUint(data, offset);
  offset += 4;
  obj.ulUnicodeRange3 = bin.readUint(data, offset);
  offset += 4;
  obj.ulUnicodeRange4 = bin.readUint(data, offset);
  offset += 4;
  obj.achVendID = [bin.readInt8(data, offset), bin.readInt8(data, offset + 1), bin.readInt8(data, offset + 2), bin.readInt8(data, offset + 3)];
  offset += 4;
  obj.fsSelection = bin.readUshort(data, offset);
  offset += 2;
  obj.usFirstCharIndex = bin.readUshort(data, offset);
  offset += 2;
  obj.usLastCharIndex = bin.readUshort(data, offset);
  offset += 2;
  obj.sTypoAscender = bin.readShort(data, offset);
  offset += 2;
  obj.sTypoDescender = bin.readShort(data, offset);
  offset += 2;
  obj.sTypoLineGap = bin.readShort(data, offset);
  offset += 2;
  obj.usWinAscent = bin.readUshort(data, offset);
  offset += 2;
  obj.usWinDescent = bin.readUshort(data, offset);
  offset += 2;
  return offset;
};
Typr["OS/2"].version1 = function(data, offset, obj) {
  var bin = Typr._bin;
  offset = Typr["OS/2"].version0(data, offset, obj);
  obj.ulCodePageRange1 = bin.readUint(data, offset);
  offset += 4;
  obj.ulCodePageRange2 = bin.readUint(data, offset);
  offset += 4;
  return offset;
};
Typr["OS/2"].version2 = function(data, offset, obj) {
  var bin = Typr._bin;
  offset = Typr["OS/2"].version1(data, offset, obj);
  obj.sxHeight = bin.readShort(data, offset);
  offset += 2;
  obj.sCapHeight = bin.readShort(data, offset);
  offset += 2;
  obj.usDefault = bin.readUshort(data, offset);
  offset += 2;
  obj.usBreak = bin.readUshort(data, offset);
  offset += 2;
  obj.usMaxContext = bin.readUshort(data, offset);
  offset += 2;
  return offset;
};
Typr["OS/2"].version5 = function(data, offset, obj) {
  var bin = Typr._bin;
  offset = Typr["OS/2"].version2(data, offset, obj);
  obj.usLowerOpticalPointSize = bin.readUshort(data, offset);
  offset += 2;
  obj.usUpperOpticalPointSize = bin.readUshort(data, offset);
  offset += 2;
  return offset;
};
Typr.post = {};
Typr.post.parse = function(data, offset, length) {
  var bin = Typr._bin;
  var obj = {};
  obj.version = bin.readFixed(data, offset);
  offset += 4;
  obj.italicAngle = bin.readFixed(data, offset);
  offset += 4;
  obj.underlinePosition = bin.readShort(data, offset);
  offset += 2;
  obj.underlineThickness = bin.readShort(data, offset);
  offset += 2;
  return obj;
};
Typr.SVG = {};
Typr.SVG.parse = function(data, offset, length) {
  var bin = Typr._bin;
  var obj = { entries: [] };
  var offset0 = offset;
  bin.readUshort(data, offset);
  offset += 2;
  var svgDocIndexOffset = bin.readUint(data, offset);
  offset += 4;
  bin.readUint(data, offset);
  offset += 4;
  offset = svgDocIndexOffset + offset0;
  var numEntries = bin.readUshort(data, offset);
  offset += 2;
  for (var i = 0; i < numEntries; i++) {
    var startGlyphID = bin.readUshort(data, offset);
    offset += 2;
    var endGlyphID = bin.readUshort(data, offset);
    offset += 2;
    var svgDocOffset = bin.readUint(data, offset);
    offset += 4;
    var svgDocLength = bin.readUint(data, offset);
    offset += 4;
    var sbuf = new Uint8Array(data.buffer, offset0 + svgDocOffset + svgDocIndexOffset, svgDocLength);
    var svg = bin.readUTF8(sbuf, 0, sbuf.length);
    for (var f = startGlyphID; f <= endGlyphID; f++) {
      obj.entries[f] = svg;
    }
  }
  return obj;
};
Typr.SVG.toPath = function(str) {
  var pth = { cmds: [], crds: [] };
  if (str == null)
    return pth;
  var prsr = new DOMParser();
  var doc = prsr["parseFromString"](str, "image/svg+xml");
  var svg = doc.firstChild;
  while (svg.tagName != "svg")
    svg = svg.nextSibling;
  var vb = svg.getAttribute("viewBox");
  if (vb)
    vb = vb.trim().split(" ").map(parseFloat);
  else
    vb = [0, 0, 1e3, 1e3];
  Typr.SVG._toPath(svg.children, pth);
  for (var i = 0; i < pth.crds.length; i += 2) {
    var x = pth.crds[i], y = pth.crds[i + 1];
    x -= vb[0];
    y -= vb[1];
    y = -y;
    pth.crds[i] = x;
    pth.crds[i + 1] = y;
  }
  return pth;
};
Typr.SVG._toPath = function(nds, pth, fill) {
  for (var ni = 0; ni < nds.length; ni++) {
    var nd = nds[ni], tn = nd.tagName;
    var cfl = nd.getAttribute("fill");
    if (cfl == null)
      cfl = fill;
    if (tn == "g")
      Typr.SVG._toPath(nd.children, pth, cfl);
    else if (tn == "path") {
      pth.cmds.push(cfl ? cfl : "#000000");
      var d = nd.getAttribute("d");
      var toks = Typr.SVG._tokens(d);
      Typr.SVG._toksToPath(toks, pth);
      pth.cmds.push("X");
    } else if (tn == "defs")
      ;
    else
      console.warn(tn, nd);
  }
};
Typr.SVG._tokens = function(d) {
  var ts = [], off = 0, rn = false, cn = "";
  while (off < d.length) {
    var cc = d.charCodeAt(off), ch = d.charAt(off);
    off++;
    var isNum = 48 <= cc && cc <= 57 || ch == "." || ch == "-";
    if (rn) {
      if (ch == "-") {
        ts.push(parseFloat(cn));
        cn = ch;
      } else if (isNum)
        cn += ch;
      else {
        ts.push(parseFloat(cn));
        if (ch != "," && ch != " ")
          ts.push(ch);
        rn = false;
      }
    } else {
      if (isNum) {
        cn = ch;
        rn = true;
      } else if (ch != "," && ch != " ")
        ts.push(ch);
    }
  }
  if (rn)
    ts.push(parseFloat(cn));
  return ts;
};
Typr.SVG._toksToPath = function(ts, pth) {
  var i = 0, x = 0, y = 0, ox = 0, oy = 0;
  var pc = { "M": 2, "L": 2, "H": 1, "V": 1, "S": 4, "C": 6 };
  var cmds = pth.cmds, crds = pth.crds;
  while (i < ts.length) {
    var cmd = ts[i];
    i++;
    if (cmd == "z") {
      cmds.push("Z");
      x = ox;
      y = oy;
    } else {
      var cmu = cmd.toUpperCase();
      var ps = pc[cmu], reps = Typr.SVG._reps(ts, i, ps);
      for (var j = 0; j < reps; j++) {
        var xi = 0, yi = 0;
        if (cmd != cmu) {
          xi = x;
          yi = y;
        }
        if (cmu == "M") {
          x = xi + ts[i++];
          y = yi + ts[i++];
          cmds.push("M");
          crds.push(x, y);
          ox = x;
          oy = y;
        } else if (cmu == "L") {
          x = xi + ts[i++];
          y = yi + ts[i++];
          cmds.push("L");
          crds.push(x, y);
        } else if (cmu == "H") {
          x = xi + ts[i++];
          cmds.push("L");
          crds.push(x, y);
        } else if (cmu == "V") {
          y = yi + ts[i++];
          cmds.push("L");
          crds.push(x, y);
        } else if (cmu == "C") {
          var x1 = xi + ts[i++], y1 = yi + ts[i++], x2 = xi + ts[i++], y2 = yi + ts[i++], x3 = xi + ts[i++], y3 = yi + ts[i++];
          cmds.push("C");
          crds.push(x1, y1, x2, y2, x3, y3);
          x = x3;
          y = y3;
        } else if (cmu == "S") {
          var co = Math.max(crds.length - 4, 0);
          var x1 = x + x - crds[co], y1 = y + y - crds[co + 1];
          var x2 = xi + ts[i++], y2 = yi + ts[i++], x3 = xi + ts[i++], y3 = yi + ts[i++];
          cmds.push("C");
          crds.push(x1, y1, x2, y2, x3, y3);
          x = x3;
          y = y3;
        } else
          console.warn("Unknown SVG command " + cmd);
      }
    }
  }
};
Typr.SVG._reps = function(ts, off, ps) {
  var i = off;
  while (i < ts.length) {
    if (typeof ts[i] == "string")
      break;
    i += ps;
  }
  return (i - off) / ps;
};
if (Typr == null)
  Typr = {};
if (Typr.U == null)
  Typr.U = {};
Typr.U.codeToGlyph = function(font, code) {
  var cmap = font.cmap;
  for (var _i = 0, _a = [cmap.p0e4, cmap.p3e1, cmap.p3e10, cmap.p0e3, cmap.p1e0]; _i < _a.length; _i++) {
    var tind = _a[_i];
    if (tind == null)
      continue;
    var tab = cmap.tables[tind];
    if (tab.format == 0) {
      if (code >= tab.map.length)
        continue;
      return tab.map[code];
    } else if (tab.format == 4) {
      var sind = -1;
      for (var i = 0; i < tab.endCount.length; i++) {
        if (code <= tab.endCount[i]) {
          sind = i;
          break;
        }
      }
      if (sind == -1)
        continue;
      if (tab.startCount[sind] > code)
        continue;
      var gli = 0;
      if (tab.idRangeOffset[sind] != 0) {
        gli = tab.glyphIdArray[code - tab.startCount[sind] + (tab.idRangeOffset[sind] >> 1) - (tab.idRangeOffset.length - sind)];
      } else {
        gli = code + tab.idDelta[sind];
      }
      return gli & 65535;
    } else if (tab.format == 12) {
      if (code > tab.groups[tab.groups.length - 1][1])
        continue;
      for (var i = 0; i < tab.groups.length; i++) {
        var grp = tab.groups[i];
        if (grp[0] <= code && code <= grp[1])
          return grp[2] + (code - grp[0]);
      }
      continue;
    } else {
      throw "unknown cmap table format " + tab.format;
    }
  }
  return 0;
};
Typr.U.glyphToPath = function(font, gid) {
  var path = { cmds: [], crds: [] };
  if (font.SVG && font.SVG.entries[gid]) {
    var p = font.SVG.entries[gid];
    if (p == null)
      return path;
    if (typeof p == "string") {
      p = Typr.SVG.toPath(p);
      font.SVG.entries[gid] = p;
    }
    return p;
  } else if (font.CFF) {
    var state = { x: 0, y: 0, stack: [], nStems: 0, haveWidth: false, width: font.CFF.Private ? font.CFF.Private.defaultWidthX : 0, open: false };
    var cff = font.CFF, pdct = font.CFF.Private;
    if (cff.ROS) {
      var gi = 0;
      while (cff.FDSelect[gi + 2] <= gid)
        gi += 2;
      pdct = cff.FDArray[cff.FDSelect[gi + 1]].Private;
    }
    Typr.U._drawCFF(font.CFF.CharStrings[gid], state, cff, pdct, path);
  } else if (font.glyf) {
    Typr.U._drawGlyf(gid, font, path);
  }
  return path;
};
Typr.U._drawGlyf = function(gid, font, path) {
  var gl = font.glyf[gid];
  if (gl == null)
    gl = font.glyf[gid] = Typr.glyf._parseGlyf(font, gid);
  if (gl != null) {
    if (gl.noc > -1) {
      Typr.U._simpleGlyph(gl, path);
    } else {
      Typr.U._compoGlyph(gl, font, path);
    }
  }
};
Typr.U._simpleGlyph = function(gl, p) {
  for (var c = 0; c < gl.noc; c++) {
    var i0 = c == 0 ? 0 : gl.endPts[c - 1] + 1;
    var il = gl.endPts[c];
    for (var i = i0; i <= il; i++) {
      var pr = i == i0 ? il : i - 1;
      var nx = i == il ? i0 : i + 1;
      var onCurve = gl.flags[i] & 1;
      var prOnCurve = gl.flags[pr] & 1;
      var nxOnCurve = gl.flags[nx] & 1;
      var x = gl.xs[i], y = gl.ys[i];
      if (i == i0) {
        if (onCurve) {
          if (prOnCurve) {
            Typr.U.P.moveTo(p, gl.xs[pr], gl.ys[pr]);
          } else {
            Typr.U.P.moveTo(p, x, y);
            continue;
          }
        } else {
          if (prOnCurve) {
            Typr.U.P.moveTo(p, gl.xs[pr], gl.ys[pr]);
          } else {
            Typr.U.P.moveTo(p, (gl.xs[pr] + x) / 2, (gl.ys[pr] + y) / 2);
          }
        }
      }
      if (onCurve) {
        if (prOnCurve)
          Typr.U.P.lineTo(p, x, y);
      } else {
        if (nxOnCurve) {
          Typr.U.P.qcurveTo(p, x, y, gl.xs[nx], gl.ys[nx]);
        } else {
          Typr.U.P.qcurveTo(p, x, y, (x + gl.xs[nx]) / 2, (y + gl.ys[nx]) / 2);
        }
      }
    }
    Typr.U.P.closePath(p);
  }
};
Typr.U._compoGlyph = function(gl, font, p) {
  for (var j = 0; j < gl.parts.length; j++) {
    var path = { cmds: [], crds: [] };
    var prt = gl.parts[j];
    Typr.U._drawGlyf(prt.glyphIndex, font, path);
    var m = prt.m;
    for (var i = 0; i < path.crds.length; i += 2) {
      var x = path.crds[i], y = path.crds[i + 1];
      p.crds.push(x * m.a + y * m.b + m.tx);
      p.crds.push(x * m.c + y * m.d + m.ty);
    }
    for (var i = 0; i < path.cmds.length; i++) {
      p.cmds.push(path.cmds[i]);
    }
  }
};
Typr.U._getGlyphClass = function(g, cd) {
  var intr = Typr._lctf.getInterval(cd, g);
  return intr == -1 ? 0 : cd[intr + 2];
};
Typr.U.getPairAdjustment = function(font, g1, g2) {
  var hasGPOSkern = false;
  if (font.GPOS) {
    var gpos = font["GPOS"];
    var llist = gpos.lookupList, flist = gpos.featureList;
    var tused = [];
    for (var i = 0; i < flist.length; i++) {
      var fl = flist[i];
      if (fl.tag != "kern")
        continue;
      hasGPOSkern = true;
      for (var ti = 0; ti < fl.tab.length; ti++) {
        if (tused[fl.tab[ti]])
          continue;
        tused[fl.tab[ti]] = true;
        var tab = llist[fl.tab[ti]];
        for (var j = 0; j < tab.tabs.length; j++) {
          if (tab.tabs[j] == null)
            continue;
          var ltab = tab.tabs[j], ind;
          if (ltab.coverage) {
            ind = Typr._lctf.coverageIndex(ltab.coverage, g1);
            if (ind == -1)
              continue;
          }
          if (tab.ltype == 1)
            ;
          else if (tab.ltype == 2) {
            var adj = null;
            if (ltab.fmt == 1) {
              var right = ltab.pairsets[ind];
              for (var i = 0; i < right.length; i++) {
                if (right[i].gid2 == g2)
                  adj = right[i];
              }
            } else if (ltab.fmt == 2) {
              var c1 = Typr.U._getGlyphClass(g1, ltab.classDef1);
              var c2 = Typr.U._getGlyphClass(g2, ltab.classDef2);
              adj = ltab.matrix[c1][c2];
            }
            if (adj) {
              var offset = 0;
              if (adj.val1 && adj.val1[2])
                offset += adj.val1[2];
              if (adj.val2 && adj.val2[0])
                offset += adj.val2[0];
              return offset;
            }
          }
        }
      }
    }
  }
  if (font.kern && !hasGPOSkern) {
    var ind1 = font.kern.glyph1.indexOf(g1);
    if (ind1 != -1) {
      var ind2 = font.kern.rval[ind1].glyph2.indexOf(g2);
      if (ind2 != -1)
        return font.kern.rval[ind1].vals[ind2];
    }
  }
  return 0;
};
Typr.U.stringToGlyphs = function(font, str) {
  var gls = [];
  for (var i = 0; i < str.length; i++) {
    var cc = str.codePointAt(i);
    if (cc > 65535)
      i++;
    gls.push(Typr.U.codeToGlyph(font, cc));
  }
  for (var i = 0; i < str.length; i++) {
    var cc = str.codePointAt(i);
    if (cc == 2367) {
      var t = gls[i - 1];
      gls[i - 1] = gls[i];
      gls[i] = t;
    }
    if (cc > 65535)
      i++;
  }
  var gsub = font["GSUB"];
  if (gsub == null)
    return gls;
  var llist = gsub.lookupList, flist = gsub.featureList;
  var cligs = [
    "rlig",
    "liga",
    "mset",
    "isol",
    "init",
    "fina",
    "medi",
    "half",
    "pres",
    "blws"
    /* Tibetan fonts like Himalaya.ttf */
  ];
  var tused = [];
  for (var fi = 0; fi < flist.length; fi++) {
    var fl = flist[fi];
    if (cligs.indexOf(fl.tag) == -1)
      continue;
    for (var ti = 0; ti < fl.tab.length; ti++) {
      if (tused[fl.tab[ti]])
        continue;
      tused[fl.tab[ti]] = true;
      var tab = llist[fl.tab[ti]];
      for (var ci = 0; ci < gls.length; ci++) {
        var feat = Typr.U._getWPfeature(str, ci);
        if ("isol,init,fina,medi".indexOf(fl.tag) != -1 && fl.tag != feat)
          continue;
        Typr.U._applySubs(gls, ci, tab, llist);
      }
    }
  }
  return gls;
};
Typr.U._getWPfeature = function(str, ci) {
  var wsep = '\n	" ,.:;!?()  ،';
  var R = "آأؤإاةدذرزوٱٲٳٵٶٷڈډڊڋڌڍڎڏڐڑڒړڔڕږڗژڙۀۃۄۅۆۇۈۉۊۋۍۏےۓەۮۯܐܕܖܗܘܙܞܨܪܬܯݍݙݚݛݫݬݱݳݴݸݹࡀࡆࡇࡉࡔࡧࡩࡪࢪࢫࢬࢮࢱࢲࢹૅેૉ૊૎૏ૐ૑૒૝ૡ૤૯஁ஃ஄அஉ஌எஏ஑னப஫஬";
  var L = "ꡲ્૗";
  var slft = ci == 0 || wsep.indexOf(str[ci - 1]) != -1;
  var srgt = ci == str.length - 1 || wsep.indexOf(str[ci + 1]) != -1;
  if (!slft && R.indexOf(str[ci - 1]) != -1)
    slft = true;
  if (!srgt && R.indexOf(str[ci]) != -1)
    srgt = true;
  if (!srgt && L.indexOf(str[ci + 1]) != -1)
    srgt = true;
  if (!slft && L.indexOf(str[ci]) != -1)
    slft = true;
  var feat = null;
  if (slft) {
    feat = srgt ? "isol" : "init";
  } else {
    feat = srgt ? "fina" : "medi";
  }
  return feat;
};
Typr.U._applySubs = function(gls, ci, tab, llist) {
  var rlim = gls.length - ci - 1;
  for (var j = 0; j < tab.tabs.length; j++) {
    if (tab.tabs[j] == null)
      continue;
    var ltab = tab.tabs[j], ind;
    if (ltab.coverage) {
      ind = Typr._lctf.coverageIndex(ltab.coverage, gls[ci]);
      if (ind == -1)
        continue;
    }
    if (tab.ltype == 1) {
      gls[ci];
      if (ltab.fmt == 1)
        gls[ci] = gls[ci] + ltab.delta;
      else
        gls[ci] = ltab.newg[ind];
    } else if (tab.ltype == 4) {
      var vals = ltab.vals[ind];
      for (var k = 0; k < vals.length; k++) {
        var lig = vals[k], rl = lig.chain.length;
        if (rl > rlim)
          continue;
        var good = true, em1 = 0;
        for (var l = 0; l < rl; l++) {
          while (gls[ci + em1 + (1 + l)] == -1)
            em1++;
          if (lig.chain[l] != gls[ci + em1 + (1 + l)])
            good = false;
        }
        if (!good)
          continue;
        gls[ci] = lig.nglyph;
        for (var l = 0; l < rl + em1; l++)
          gls[ci + l + 1] = -1;
        break;
      }
    } else if (tab.ltype == 5 && ltab.fmt == 2) {
      var cind = Typr._lctf.getInterval(ltab.cDef, gls[ci]);
      var cls = ltab.cDef[cind + 2], scs = ltab.scset[cls];
      for (var i = 0; i < scs.length; i++) {
        var sc = scs[i], inp = sc.input;
        if (inp.length > rlim)
          continue;
        var good = true;
        for (var l = 0; l < inp.length; l++) {
          var cind2 = Typr._lctf.getInterval(ltab.cDef, gls[ci + 1 + l]);
          if (cind == -1 && ltab.cDef[cind2 + 2] != inp[l]) {
            good = false;
            break;
          }
        }
        if (!good)
          continue;
        var lrs = sc.substLookupRecords;
        for (var k = 0; k < lrs.length; k += 2) {
          lrs[k];
          lrs[k + 1];
        }
      }
    } else if (tab.ltype == 6 && ltab.fmt == 3) {
      if (!Typr.U._glsCovered(gls, ltab.backCvg, ci - ltab.backCvg.length))
        continue;
      if (!Typr.U._glsCovered(gls, ltab.inptCvg, ci))
        continue;
      if (!Typr.U._glsCovered(gls, ltab.ahedCvg, ci + ltab.inptCvg.length))
        continue;
      var lr = ltab.lookupRec;
      for (var i = 0; i < lr.length; i += 2) {
        var cind = lr[i], tab2 = llist[lr[i + 1]];
        Typr.U._applySubs(gls, ci + cind, tab2, llist);
      }
    }
  }
};
Typr.U._glsCovered = function(gls, cvgs, ci) {
  for (var i = 0; i < cvgs.length; i++) {
    var ind = Typr._lctf.coverageIndex(cvgs[i], gls[ci + i]);
    if (ind == -1)
      return false;
  }
  return true;
};
Typr.U.glyphsToPath = function(font, gls, clr) {
  var tpath = { cmds: [], crds: [] };
  var x = 0;
  for (var i = 0; i < gls.length; i++) {
    var gid = gls[i];
    if (gid == -1)
      continue;
    var gid2 = i < gls.length - 1 && gls[i + 1] != -1 ? gls[i + 1] : 0;
    var path = Typr.U.glyphToPath(font, gid);
    for (var j = 0; j < path.crds.length; j += 2) {
      tpath.crds.push(path.crds[j] + x);
      tpath.crds.push(path.crds[j + 1]);
    }
    if (clr)
      tpath.cmds.push(clr);
    for (var j = 0; j < path.cmds.length; j++)
      tpath.cmds.push(path.cmds[j]);
    if (clr)
      tpath.cmds.push("X");
    x += font.hmtx.aWidth[gid];
    if (i < gls.length - 1)
      x += Typr.U.getPairAdjustment(font, gid, gid2);
  }
  return tpath;
};
Typr.U.pathToSVG = function(path, prec) {
  if (prec == null)
    prec = 5;
  var out = [], co = 0, lmap = { "M": 2, "L": 2, "Q": 4, "C": 6 };
  for (var i = 0; i < path.cmds.length; i++) {
    var cmd = path.cmds[i], cn = co + (lmap[cmd] ? lmap[cmd] : 0);
    out.push(cmd);
    while (co < cn) {
      var c = path.crds[co++];
      out.push(parseFloat(c.toFixed(prec)) + (co == cn ? "" : " "));
    }
  }
  return out.join("");
};
Typr.U.pathToContext = function(path, ctx) {
  var c = 0, crds = path.crds;
  for (var j = 0; j < path.cmds.length; j++) {
    var cmd = path.cmds[j];
    if (cmd == "M") {
      ctx.moveTo(crds[c], crds[c + 1]);
      c += 2;
    } else if (cmd == "L") {
      ctx.lineTo(crds[c], crds[c + 1]);
      c += 2;
    } else if (cmd == "C") {
      ctx.bezierCurveTo(crds[c], crds[c + 1], crds[c + 2], crds[c + 3], crds[c + 4], crds[c + 5]);
      c += 6;
    } else if (cmd == "Q") {
      ctx.quadraticCurveTo(crds[c], crds[c + 1], crds[c + 2], crds[c + 3]);
      c += 4;
    } else if (cmd.charAt(0) == "#") {
      ctx.beginPath();
      ctx.fillStyle = cmd;
    } else if (cmd == "Z") {
      ctx.closePath();
    } else if (cmd == "X") {
      ctx.fill();
    }
  }
};
Typr.U.P = {};
Typr.U.P.moveTo = function(p, x, y) {
  p.cmds.push("M");
  p.crds.push(x, y);
};
Typr.U.P.lineTo = function(p, x, y) {
  p.cmds.push("L");
  p.crds.push(x, y);
};
Typr.U.P.curveTo = function(p, a, b, c, d, e, f) {
  p.cmds.push("C");
  p.crds.push(a, b, c, d, e, f);
};
Typr.U.P.qcurveTo = function(p, a, b, c, d) {
  p.cmds.push("Q");
  p.crds.push(a, b, c, d);
};
Typr.U.P.closePath = function(p) {
  p.cmds.push("Z");
};
Typr.U._drawCFF = function(cmds, state, font, pdct, p) {
  var stack = state.stack;
  var nStems = state.nStems, haveWidth = state.haveWidth, width = state.width, open = state.open;
  var i = 0;
  var x = state.x, y = state.y, c1x = 0, c1y = 0, c2x = 0, c2y = 0, c3x = 0, c3y = 0, c4x = 0, c4y = 0, jpx = 0, jpy = 0;
  var o = { val: 0, size: 0 };
  while (i < cmds.length) {
    Typr.CFF.getCharString(cmds, i, o);
    var v = o.val;
    i += o.size;
    if (v == "o1" || v == "o18") {
      var hasWidthArg;
      hasWidthArg = stack.length % 2 !== 0;
      if (hasWidthArg && !haveWidth) {
        width = stack.shift() + pdct.nominalWidthX;
      }
      nStems += stack.length >> 1;
      stack.length = 0;
      haveWidth = true;
    } else if (v == "o3" || v == "o23") {
      var hasWidthArg;
      hasWidthArg = stack.length % 2 !== 0;
      if (hasWidthArg && !haveWidth) {
        width = stack.shift() + pdct.nominalWidthX;
      }
      nStems += stack.length >> 1;
      stack.length = 0;
      haveWidth = true;
    } else if (v == "o4") {
      if (stack.length > 1 && !haveWidth) {
        width = stack.shift() + pdct.nominalWidthX;
        haveWidth = true;
      }
      if (open)
        Typr.U.P.closePath(p);
      y += stack.pop();
      Typr.U.P.moveTo(p, x, y);
      open = true;
    } else if (v == "o5") {
      while (stack.length > 0) {
        x += stack.shift();
        y += stack.shift();
        Typr.U.P.lineTo(p, x, y);
      }
    } else if (v == "o6" || v == "o7") {
      var count = stack.length;
      var isX = v == "o6";
      for (var j = 0; j < count; j++) {
        var sval = stack.shift();
        if (isX) {
          x += sval;
        } else {
          y += sval;
        }
        isX = !isX;
        Typr.U.P.lineTo(p, x, y);
      }
    } else if (v == "o8" || v == "o24") {
      var count = stack.length;
      var index = 0;
      while (index + 6 <= count) {
        c1x = x + stack.shift();
        c1y = y + stack.shift();
        c2x = c1x + stack.shift();
        c2y = c1y + stack.shift();
        x = c2x + stack.shift();
        y = c2y + stack.shift();
        Typr.U.P.curveTo(p, c1x, c1y, c2x, c2y, x, y);
        index += 6;
      }
      if (v == "o24") {
        x += stack.shift();
        y += stack.shift();
        Typr.U.P.lineTo(p, x, y);
      }
    } else if (v == "o11") {
      break;
    } else if (v == "o1234" || v == "o1235" || v == "o1236" || v == "o1237") {
      if (v == "o1234") {
        c1x = x + stack.shift();
        c1y = y;
        c2x = c1x + stack.shift();
        c2y = c1y + stack.shift();
        jpx = c2x + stack.shift();
        jpy = c2y;
        c3x = jpx + stack.shift();
        c3y = c2y;
        c4x = c3x + stack.shift();
        c4y = y;
        x = c4x + stack.shift();
        Typr.U.P.curveTo(p, c1x, c1y, c2x, c2y, jpx, jpy);
        Typr.U.P.curveTo(p, c3x, c3y, c4x, c4y, x, y);
      }
      if (v == "o1235") {
        c1x = x + stack.shift();
        c1y = y + stack.shift();
        c2x = c1x + stack.shift();
        c2y = c1y + stack.shift();
        jpx = c2x + stack.shift();
        jpy = c2y + stack.shift();
        c3x = jpx + stack.shift();
        c3y = jpy + stack.shift();
        c4x = c3x + stack.shift();
        c4y = c3y + stack.shift();
        x = c4x + stack.shift();
        y = c4y + stack.shift();
        stack.shift();
        Typr.U.P.curveTo(p, c1x, c1y, c2x, c2y, jpx, jpy);
        Typr.U.P.curveTo(p, c3x, c3y, c4x, c4y, x, y);
      }
      if (v == "o1236") {
        c1x = x + stack.shift();
        c1y = y + stack.shift();
        c2x = c1x + stack.shift();
        c2y = c1y + stack.shift();
        jpx = c2x + stack.shift();
        jpy = c2y;
        c3x = jpx + stack.shift();
        c3y = c2y;
        c4x = c3x + stack.shift();
        c4y = c3y + stack.shift();
        x = c4x + stack.shift();
        Typr.U.P.curveTo(p, c1x, c1y, c2x, c2y, jpx, jpy);
        Typr.U.P.curveTo(p, c3x, c3y, c4x, c4y, x, y);
      }
      if (v == "o1237") {
        c1x = x + stack.shift();
        c1y = y + stack.shift();
        c2x = c1x + stack.shift();
        c2y = c1y + stack.shift();
        jpx = c2x + stack.shift();
        jpy = c2y + stack.shift();
        c3x = jpx + stack.shift();
        c3y = jpy + stack.shift();
        c4x = c3x + stack.shift();
        c4y = c3y + stack.shift();
        if (Math.abs(c4x - x) > Math.abs(c4y - y)) {
          x = c4x + stack.shift();
        } else {
          y = c4y + stack.shift();
        }
        Typr.U.P.curveTo(p, c1x, c1y, c2x, c2y, jpx, jpy);
        Typr.U.P.curveTo(p, c3x, c3y, c4x, c4y, x, y);
      }
    } else if (v == "o14") {
      if (stack.length > 0 && !haveWidth) {
        width = stack.shift() + font.nominalWidthX;
        haveWidth = true;
      }
      if (stack.length == 4) {
        var adx = stack.shift();
        var ady = stack.shift();
        var bchar = stack.shift();
        var achar = stack.shift();
        var bind2 = Typr.CFF.glyphBySE(font, bchar);
        var aind = Typr.CFF.glyphBySE(font, achar);
        Typr.U._drawCFF(font.CharStrings[bind2], state, font, pdct, p);
        state.x = adx;
        state.y = ady;
        Typr.U._drawCFF(font.CharStrings[aind], state, font, pdct, p);
      }
      if (open) {
        Typr.U.P.closePath(p);
        open = false;
      }
    } else if (v == "o19" || v == "o20") {
      var hasWidthArg;
      hasWidthArg = stack.length % 2 !== 0;
      if (hasWidthArg && !haveWidth) {
        width = stack.shift() + pdct.nominalWidthX;
      }
      nStems += stack.length >> 1;
      stack.length = 0;
      haveWidth = true;
      i += nStems + 7 >> 3;
    } else if (v == "o21") {
      if (stack.length > 2 && !haveWidth) {
        width = stack.shift() + pdct.nominalWidthX;
        haveWidth = true;
      }
      y += stack.pop();
      x += stack.pop();
      if (open)
        Typr.U.P.closePath(p);
      Typr.U.P.moveTo(p, x, y);
      open = true;
    } else if (v == "o22") {
      if (stack.length > 1 && !haveWidth) {
        width = stack.shift() + pdct.nominalWidthX;
        haveWidth = true;
      }
      x += stack.pop();
      if (open)
        Typr.U.P.closePath(p);
      Typr.U.P.moveTo(p, x, y);
      open = true;
    } else if (v == "o25") {
      while (stack.length > 6) {
        x += stack.shift();
        y += stack.shift();
        Typr.U.P.lineTo(p, x, y);
      }
      c1x = x + stack.shift();
      c1y = y + stack.shift();
      c2x = c1x + stack.shift();
      c2y = c1y + stack.shift();
      x = c2x + stack.shift();
      y = c2y + stack.shift();
      Typr.U.P.curveTo(p, c1x, c1y, c2x, c2y, x, y);
    } else if (v == "o26") {
      if (stack.length % 2) {
        x += stack.shift();
      }
      while (stack.length > 0) {
        c1x = x;
        c1y = y + stack.shift();
        c2x = c1x + stack.shift();
        c2y = c1y + stack.shift();
        x = c2x;
        y = c2y + stack.shift();
        Typr.U.P.curveTo(p, c1x, c1y, c2x, c2y, x, y);
      }
    } else if (v == "o27") {
      if (stack.length % 2) {
        y += stack.shift();
      }
      while (stack.length > 0) {
        c1x = x + stack.shift();
        c1y = y;
        c2x = c1x + stack.shift();
        c2y = c1y + stack.shift();
        x = c2x + stack.shift();
        y = c2y;
        Typr.U.P.curveTo(p, c1x, c1y, c2x, c2y, x, y);
      }
    } else if (v == "o10" || v == "o29") {
      var obj = v == "o10" ? pdct : font;
      if (stack.length == 0) {
        console.warn("error: empty stack");
      } else {
        var ind = stack.pop();
        var subr = obj.Subrs[ind + obj.Bias];
        state.x = x;
        state.y = y;
        state.nStems = nStems;
        state.haveWidth = haveWidth;
        state.width = width;
        state.open = open;
        Typr.U._drawCFF(subr, state, font, pdct, p);
        x = state.x;
        y = state.y;
        nStems = state.nStems;
        haveWidth = state.haveWidth;
        width = state.width;
        open = state.open;
      }
    } else if (v == "o30" || v == "o31") {
      var count, count1 = stack.length;
      var index = 0;
      var alternate = v == "o31";
      count = count1 & ~2;
      index += count1 - count;
      while (index < count) {
        if (alternate) {
          c1x = x + stack.shift();
          c1y = y;
          c2x = c1x + stack.shift();
          c2y = c1y + stack.shift();
          y = c2y + stack.shift();
          if (count - index == 5) {
            x = c2x + stack.shift();
            index++;
          } else {
            x = c2x;
          }
          alternate = false;
        } else {
          c1x = x;
          c1y = y + stack.shift();
          c2x = c1x + stack.shift();
          c2y = c1y + stack.shift();
          x = c2x + stack.shift();
          if (count - index == 5) {
            y = c2y + stack.shift();
            index++;
          } else {
            y = c2y;
          }
          alternate = true;
        }
        Typr.U.P.curveTo(p, c1x, c1y, c2x, c2y, x, y);
        index += 4;
      }
    } else if ((v + "").charAt(0) == "o") {
      console.warn("Unknown operation: " + v, cmds);
      throw v;
    } else
      stack.push(v);
  }
  state.x = x;
  state.y = y;
  state.nStems = nStems;
  state.haveWidth = haveWidth;
  state.width = width;
  state.open = open;
};
Typr$1.Typr = Typr;
var Typr_js_1 = Typr$1;
var friendlyTags = { "aalt": "Access All Alternates", "abvf": "Above-base Forms", "abvm": "Above - base Mark Positioning", "abvs": "Above - base Substitutions", "afrc": "Alternative Fractions", "akhn": "Akhands", "blwf": "Below - base Forms", "blwm": "Below - base Mark Positioning", "blws": "Below - base Substitutions", "calt": "Contextual Alternates", "case": "Case - Sensitive Forms", "ccmp": "Glyph Composition / Decomposition", "cfar": "Conjunct Form After Ro", "cjct": "Conjunct Forms", "clig": "Contextual Ligatures", "cpct": "Centered CJK Punctuation", "cpsp": "Capital Spacing", "cswh": "Contextual Swash", "curs": "Cursive Positioning", "c2pc": "Petite Capitals From Capitals", "c2sc": "Small Capitals From Capitals", "dist": "Distances", "dlig": "Discretionary Ligatures", "dnom": "Denominators", "dtls": "Dotless Forms", "expt": "Expert Forms", "falt": "Final Glyph on Line Alternates", "fin2": "Terminal Forms #2", "fin3": "Terminal Forms #3", "fina": "Terminal Forms", "flac": "Flattened accent forms", "frac": "Fractions", "fwid": "Full Widths", "half": "Half Forms", "haln": "Halant Forms", "halt": "Alternate Half Widths", "hist": "Historical Forms", "hkna": "Horizontal Kana Alternates", "hlig": "Historical Ligatures", "hngl": "Hangul", "hojo": "Hojo Kanji Forms(JIS X 0212 - 1990 Kanji Forms)", "hwid": "Half Widths", "init": "Initial Forms", "isol": "Isolated Forms", "ital": "Italics", "jalt": "Justification Alternates", "jp78": "JIS78 Forms", "jp83": "JIS83 Forms", "jp90": "JIS90 Forms", "jp04": "JIS2004 Forms", "kern": "Kerning", "lfbd": "Left Bounds", "liga": "Standard Ligatures", "ljmo": "Leading Jamo Forms", "lnum": "Lining Figures", "locl": "Localized Forms", "ltra": "Left - to - right alternates", "ltrm": "Left - to - right mirrored forms", "mark": "Mark Positioning", "med2": "Medial Forms #2", "medi": "Medial Forms", "mgrk": "Mathematical Greek", "mkmk": "Mark to Mark Positioning", "mset": "Mark Positioning via Substitution", "nalt": "Alternate Annotation Forms", "nlck": "NLC Kanji Forms", "nukt": "Nukta Forms", "numr": "Numerators", "onum": "Oldstyle Figures", "opbd": "Optical Bounds", "ordn": "Ordinals", "ornm": "Ornaments", "palt": "Proportional Alternate Widths", "pcap": "Petite Capitals", "pkna": "Proportional Kana", "pnum": "Proportional Figures", "pref": "Pre - Base Forms", "pres": "Pre - base Substitutions", "pstf": "Post - base Forms", "psts": "Post - base Substitutions", "pwid": "Proportional Widths", "qwid": "Quarter Widths", "rand": "Randomize", "rclt": "Required Contextual Alternates", "rkrf": "Rakar Forms", "rlig": "Required Ligatures", "rphf": "Reph Forms", "rtbd": "Right Bounds", "rtla": "Right - to - left alternates", "rtlm": "Right - to - left mirrored forms", "ruby": "Ruby Notation Forms", "rvrn": "Required Variation Alternates", "salt": "Stylistic Alternates", "sinf": "Scientific Inferiors", "size": "Optical size", "smcp": "Small Capitals", "smpl": "Simplified Forms", "ssty": "Math script style alternates", "stch": "Stretching Glyph Decomposition", "subs": "Subscript", "sups": "Superscript", "swsh": "Swash", "titl": "Titling", "tjmo": "Trailing Jamo Forms", "tnam": "Traditional Name Forms", "tnum": "Tabular Figures", "trad": "Traditional Forms", "twid": "Third Widths", "unic": "Unicase", "valt": "Alternate Vertical Metrics", "vatu": "Vattu Variants", "vert": "Vertical Writing", "vhal": "Alternate Vertical Half Metrics", "vjmo": "Vowel Jamo Forms", "vkna": "Vertical Kana Alternates", "vkrn": "Vertical Kerning", "vpal": "Proportional Alternate Vertical Metrics", "vrt2": "Vertical Alternates and Rotation", "vrtr": "Vertical Alternates for Rotation", "zero": "Slashed Zero" };
var Font = (
  /** @class */
  function() {
    function Font2(data) {
      var obj = Typr_js_1.Typr.parse(data);
      if (!obj.length || typeof obj[0] !== "object" || typeof obj[0].hasOwnProperty !== "function") {
        throw "unable to parse font";
      }
      for (var n in obj[0]) {
        this[n] = obj[0][n];
      }
      this.enabledGSUB = {};
    }
    Font2.prototype.getFamilyName = function() {
      return this.name && (this.name.typoFamilyName || this.name.fontFamily) || "";
    };
    Font2.prototype.getSubFamilyName = function() {
      return this.name && (this.name.typoSubfamilyName || this.name.fontSubfamily) || "";
    };
    Font2.prototype.glyphToPath = function(gid) {
      return Typr_js_1.Typr.U.glyphToPath(this, gid);
    };
    Font2.prototype.getPairAdjustment = function(gid1, gid2) {
      return Typr_js_1.Typr.U.getPairAdjustment(this, gid1, gid2);
    };
    Font2.prototype.stringToGlyphs = function(str) {
      return Typr_js_1.Typr.U.stringToGlyphs(this, str);
    };
    Font2.prototype.glyphsToPath = function(gls) {
      return Typr_js_1.Typr.U.glyphsToPath(this, gls);
    };
    Font2.prototype.pathToSVG = function(path, prec) {
      return Typr_js_1.Typr.U.pathToSVG(path, prec);
    };
    Font2.prototype.pathToContext = function(path, ctx) {
      return Typr_js_1.Typr.U.pathToContext(path, ctx);
    };
    Font2.prototype.lookupFriendlyName = function(table, feature) {
      if (this[table] !== void 0) {
        var tbl = this[table];
        var feat = tbl.featureList[feature];
        return this.featureFriendlyName(feat);
      }
      return "";
    };
    Font2.prototype.featureFriendlyName = function(feature) {
      if (friendlyTags[feature.tag]) {
        return friendlyTags[feature.tag];
      }
      if (feature.tag.match(/ss[0-2][0-9]/)) {
        var name_1 = "Stylistic Set " + Number(feature.tag.substr(2, 2)).toString();
        if (feature.featureParams) {
          var version = Typr_js_1.Typr._bin.readUshort(this._data, feature.featureParams);
          if (version === 0) {
            var nameID = Typr_js_1.Typr._bin.readUshort(this._data, feature.featureParams + 2);
            if (this.name && this.name[nameID] !== void 0) {
              return name_1 + " - " + this.name[nameID];
            }
          }
        }
        return name_1;
      }
      if (feature.tag.match(/cv[0-9][0-9]/)) {
        return "Character Variant " + Number(feature.tag.substr(2, 2)).toString();
      }
      return "";
    };
    Font2.prototype.enableGSUB = function(featureNumber) {
      if (this.GSUB) {
        var feature = this.GSUB.featureList[featureNumber];
        if (feature) {
          for (var i = 0; i < feature.tab.length; ++i) {
            this.enabledGSUB[feature.tab[i]] = (this.enabledGSUB[feature.tab[i]] || 0) + 1;
          }
        }
      }
    };
    Font2.prototype.disableGSUB = function(featureNumber) {
      if (this.GSUB) {
        var feature = this.GSUB.featureList[featureNumber];
        if (feature) {
          for (var i = 0; i < feature.tab.length; ++i) {
            if (this.enabledGSUB[feature.tab[i]] > 1) {
              --this.enabledGSUB[feature.tab[i]];
            } else {
              delete this.enabledGSUB[feature.tab[i]];
            }
          }
        }
      }
    };
    Font2.prototype.codeToGlyph = function(code) {
      var g = Typr_js_1.Typr.U.codeToGlyph(this, code);
      if (this.GSUB) {
        var gls = [g];
        for (var n in this.enabledGSUB) {
          var l = this.GSUB.lookupList[n];
          Typr_js_1.Typr.U._applySubs(gls, 0, l, this.GSUB.lookupList);
        }
        if (gls.length === 1)
          return gls[0];
      }
      return g;
    };
    return Font2;
  }()
);
var Font_1 = Font;
let ttfTableCache = null;
const base64ToArrayBuffer = (base64) => {
  const data = window.atob(base64);
  const buffer = new ArrayBuffer(data.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < data.length; ++i)
    bytes[i] = data.charCodeAt(i);
  return buffer;
};
function decrypt(iframeDocument) {
  const stats = { elements: 0, chars: 0, unresolved: 0, ok: false, reason: "" };
  if (!iframeDocument) {
    stats.reason = "没有可解密的文档";
    return stats;
  }
  const elements = iframeDocument.querySelectorAll(".font-cxsecret");
  if (!elements.length) {
    stats.reason = "页面没有字体混淆";
    return stats;
  }
  const styles = iframeDocument.querySelectorAll("style");
  let tip = null;
  for (let i = 0; i < styles.length; i++) {
    if (String(styles[i].textContent || "").includes("font-cxsecret")) {
      tip = styles[i];
      break;
    }
  }
  if (!tip) {
    stats.reason = "页面有混淆文字但没找到 @font-face";
    return stats;
  }
  const fontData = String(tip.textContent || "").match(/base64,([A-Za-z0-9+/=]+)/)?.[1];
  if (!fontData) {
    stats.reason = "混淆字体里没有 base64 数据";
    return stats;
  }
  let table = null;
  try {
    if (!ttfTableCache) ttfTableCache = JSON.parse(GM_getResourceText('ttf'));
    table = ttfTableCache;
  } catch (error) {
    stats.reason = `字形对照表读取失败：${error?.message || error}`;
    return stats;
  }
  let font;
  try {
    font = new Font_1(base64ToArrayBuffer(fontData));
  } catch (error) {
    stats.reason = `混淆字体解析失败：${error?.message || error}`;
    return stats;
  }
  const chars = /* @__PURE__ */ new Set();
  elements.forEach((element) => {
    for (const char of String(element.textContent || "")) {
      stats.chars += 1;
      chars.add(char.codePointAt(0));
    }
  });
  const match = /* @__PURE__ */ new Map();
  for (const codePoint of chars) {
    if (!(codePoint >= 19968 && codePoint < 40870))
      continue;
    let glyph;
    try {
      glyph = font.codeToGlyph(codePoint);
    } catch (error) {
      continue;
    }
    if (!glyph)
      continue;
    let path;
    try {
      path = font.glyphToPath(glyph);
    } catch (error) {
      continue;
    }
    const hash = md5(JSON.stringify(path)).slice(24);
    const mapped = table[hash];
    if (mapped === void 0 || mapped === null)
      continue;
    const mappedChar = typeof mapped === "number" ? String.fromCharCode(mapped) : String(mapped);
    if (mappedChar)
      match.set(String.fromCharCode(codePoint), mappedChar);
  }
  const replaceCjk = (text, counter) => String(text ?? "").replace(/[\u4E00-\u9FAA]/g, (char) => {
    const mapped = match.get(char);
    if (mapped === void 0) {
      counter.unresolved += 1;
      return char;
    }
    return mapped;
  });
  // 字形不能完整还原时，保留页面原文，避免重试时出现部分错字。
  const pending = new Map();
  const counter = { unresolved: 0 };
  for (const element of elements) {
    const walker = iframeDocument.createTreeWalker(element, 4, null);
    for (let node=walker.nextNode(); node; node=walker.nextNode()) {
      const value = String(node.nodeValue || "");
      const next = replaceCjk(value,counter);
      if (next!==value) pending.set(node,next);
    }
  }
  stats.unresolved = counter.unresolved;
  if (stats.unresolved) return stats;
  for (const [node,value] of pending) node.nodeValue=value;
  for (const element of elements) element.classList.remove("font-cxsecret");
  stats.elements = elements.length;
  stats.ok = true;
  return stats;
}
  return decrypt;
}

})();
