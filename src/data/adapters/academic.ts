import {
  AppError,
  type DataResourceDescriptor,
  type NjuSessionAccess,
  type NjuSessionHandle,
} from "../../core/api.js";
import type { AdapterReadContext, DataAdapter } from "../registry.js";

const TERM_PATTERN = /^\d{4}-\d{4}-[12]$/;
const INDEX_PATH = "/jwapp/sys/wdkb/*default/index.do";
const CURRENT_TERM_PATH = "/jwapp/sys/wdkb/modules/jshkcb/dqxnxq.do";
const COURSE_LIST_PATH = "/jwapp/sys/wdkb/modules/xskcb/cxxskclb.do";
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

const DAY_NUMBERS: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 7,
  天: 7,
};

const DAY_PATTERN = /(?:周|星期)([一二三四五六日天])/;
const SECTION_PATTERN = /(\d{1,2})\s*-\s*(\d{1,2})\s*节/;
const SINGLE_SECTION_PATTERN = /(\d{1,2})\s*节/;
const WEEKS_PATTERN =
  /\d{1,2}(?:\s*-\s*\d{1,2})?\s*周(?:\s*\([单双]\))?(?:\s*[,，]\s*\d{1,2}(?:\s*-\s*\d{1,2})?\s*周(?:\s*\([单双]\))?)*/;

const ACADEMIC_SCOPE = "nju-academic:read";
const YEAR_PATTERN = /^\d{4}$/;
const GRADE_INDEX_PATH = "/jwapp/sys/cjcx/*default/index.do";
const GRADE_LIST_PATH = "/jwapp/sys/cjcx/modules/cjcx/cxxscjd.do";
const WARNING_INDEX_PATH = "/jwapp/sys/xyyj/*default/index.do";
const WARNING_STUDENT_PATH = "/jwapp/sys/xyyj/modules/xsxyyjjg/cxxsjbxx.do";
const WARNING_TERMS_PATH = "/jwapp/sys/xyyj/modules/xsxyyjjg/cxxsyjpcjg.do";
const WARNING_REVIEW_PATH = "/jwapp/sys/xyyj/modules/xsxyyjjg/cxxyyjjsjg.do";
const WARNING_PROGRESS_PATH = "/jwapp/sys/xyyj/modules/xsxyyjjg/cxlbxssj.do";
const PROGRAM_INDEX_PATH = "/jwapp/sys/qxfacx/*default/index.do";
const PROGRAM_LIST_PATH = "/jwapp/sys/qxfacx/modules/pyfacxepg/qxpyfacxzl.do";
const PROGRAM_DETAIL_PATH = "/jwapp/sys/jwpubapp/modules/pyfa/qxpyfacx.do";
const PROGRAM_NODES_PATH = "/jwapp/sys/jwpubapp/modules/pyfa/kzcx.do";
const PROGRAM_COURSES_PATH = "/jwapp/sys/jwpubapp/modules/pyfa/kzkccxnddz.do";
const COMMON_ROLE_PATH = "/jwapp/sys/jwpubapp/pub/setJwCommonAppRole.do";

const GRADES_RESOURCE: DataResourceDescriptor = {
  namespace: "academic",
  resource: "grades",
  schema: "nju.academic.grades",
  version: 1,
  scope: ACADEMIC_SCOPE,
  params: [],
  description: "课程成绩",
  dataExample: {
    grades: [
      {
        term: "2025-2026-2",
        courseId: "00000000",
        courseName: "示例课程",
        credits: 3,
        category: "通修",
        score: "90",
        passed: true,
      },
    ],
  },
  schemaFields: [
    { path: "grades[]", type: "object[]", description: "当前用户的课程成绩。" },
    { path: "grades[].term", type: "string", description: "学年学期代码。" },
    { path: "grades[].courseId", type: "string", description: "课程号。" },
    { path: "grades[].courseName", type: "string", description: "课程名。" },
    { path: "grades[].credits", type: "number", description: "学分；缺失时为 0。" },
    { path: "grades[].category", type: "string", description: "课程性质。" },
    { path: "grades[].score", type: "string", description: "总成绩展示值。" },
    {
      path: "grades[].passed",
      type: "boolean|null",
      description: "是否及格；无法判断时为 null。",
    },
  ],
};

const WARNINGS_RESOURCE: DataResourceDescriptor = {
  namespace: "academic",
  resource: "warnings",
  schema: "nju.academic.warnings",
  version: 1,
  scope: ACADEMIC_SCOPE,
  params: [],
  description: "学业预警",
  dataExample: {
    terms: [
      {
        term: "2025-2026-2",
        level: "1",
        result: "正常",
        message: "",
      },
    ],
    review: {
      programName: "示例培养方案",
      conclusion: "正常",
      message: "",
      completedCredits: 0,
      requiredCredits: 0,
      completedRequiredCredits: 0,
      missingRequiredCredits: 0,
    },
    progress: [
      {
        term: "2025-2026-1",
        courseId: "00000000",
        courseName: "示例课程",
        category: "通修",
        credits: 3,
        score: "90",
        note: "",
      },
    ],
  },
  schemaFields: [
    { path: "terms[]", type: "object[]", description: "按学期返回的预警结果。" },
    { path: "terms[].term", type: "string", description: "学年学期代码。" },
    { path: "terms[].level", type: "string", description: "预警级别。" },
    { path: "terms[].result", type: "string", description: "预警结论。" },
    { path: "terms[].message", type: "string", description: "预警说明。" },
    { path: "review", type: "object", description: "学期学业审核结果。" },
    { path: "review.programName", type: "string", description: "培养方案名称。" },
    { path: "review.conclusion", type: "string", description: "审核结论。" },
    { path: "progress[]", type: "object[]", description: "学业完成进度课程。" },
  ],
};

const PROGRAM_RESOURCE: DataResourceDescriptor = {
  namespace: "academic",
  resource: "program",
  schema: "nju.academic.program",
  version: 1,
  scope: ACADEMIC_SCOPE,
  params: ["programId"],
  description: "培养方案详情",
  dataExample: {
    program: {
      id: "example-program",
      name: "示例培养方案",
      year: "2025",
      college: "示例学院",
      major: "示例专业",
      track: "主修",
      minCredits: 0,
    },
    nodes: [
      {
        id: "example-node",
        parentId: "",
        name: "示例节点",
        type: "专业核心课程",
        credits: 0,
        description: "",
      },
    ],
    courses: [
      {
        nodeId: "example-node",
        courseId: "00000000",
        name: "示例课程",
        credits: 3,
        category: "核心",
        semester: "1-1",
        note: "",
      },
    ],
  },
  schemaFields: [
    { path: "program", type: "object", description: "培养方案元数据。" },
    { path: "nodes[]", type: "object[]", description: "培养方案节点树。" },
    { path: "courses[]", type: "object[]", description: "各节点下的课程。" },
  ],
};

const PROGRAMS_RESOURCE: DataResourceDescriptor = {
  namespace: "academic",
  resource: "programs",
  schema: "nju.academic.programs",
  version: 1,
  scope: ACADEMIC_SCOPE,
  params: ["year", "major", "name"],
  description: "培养方案目录",
  dataExample: {
    programs: [
      {
        id: "example-program",
        name: "示例培养方案",
        year: "2025",
        college: "示例学院",
        major: "示例专业",
        track: "主修",
        minCredits: 0,
      },
    ],
  },
  schemaFields: [
    { path: "programs[]", type: "object[]", description: "匹配的培养方案目录项。" },
    { path: "programs[].id", type: "string", description: "培养方案代码。" },
    { path: "programs[].name", type: "string", description: "培养方案名称。" },
    { path: "programs[].year", type: "string", description: "年级代码。" },
    { path: "programs[].college", type: "string", description: "院系展示名。" },
    { path: "programs[].major", type: "string", description: "专业展示名。" },
    { path: "programs[].track", type: "string", description: "修读类型展示名。" },
  ],
};

export const RESOURCES: readonly DataResourceDescriptor[] = [
  {
    namespace: "academic",
    resource: "timetable",
    schema: "nju.academic.timetable",
    version: 1,
    scope: "nju-academic:read",
    params: ["term"],
    description: "课程表",
    dataExample: {
      courses: [
        {
          id: "course-1",
          name: "示例课程",
          teacher: "示例教师",
          location: "示例楼 101",
          weekday: 1,
          startSection: 1,
          endSection: 2,
          weeks: [1, 2, 3],
        },
      ],
    },
    schemaFields: [
      {
        path: "courses[]",
        type: "object[]",
        description: "课程的上课时段列表；同一课程有多个时段时会展开成多条记录。",
      },
      {
        path: "courses[].id",
        type: "string",
        description: "教学班或课程标识；可能为空，且不保证唯一。",
      },
      {
        path: "courses[].name",
        type: "string",
        description: "课程名称；缺失时为空串。",
      },
      {
        path: "courses[].teacher",
        type: "string",
        description: "授课教师；缺失时为空串。",
      },
      {
        path: "courses[].location",
        type: "string",
        description: "上课地点；缺失时为空串。",
      },
      {
        path: "courses[].weekday",
        type: "integer",
        description: "星期，1 表示周一，7 表示周日；0 表示无法解析。",
      },
      {
        path: "courses[].startSection",
        type: "integer",
        description: "起始节次；0 表示无法解析。",
      },
      {
        path: "courses[].endSection",
        type: "integer",
        description: "结束节次；0 表示无法解析。",
      },
      {
        path: "courses[].weeks",
        type: "integer[]",
        description: "上课周次列表；无法解析时为空数组。",
      },
    ],
  },
  GRADES_RESOURCE,
  WARNINGS_RESOURCE,
  PROGRAM_RESOURCE,
  PROGRAMS_RESOURCE,
];

function validateTerm(term: string | undefined): string | null {
  if (term === undefined) return null;
  if (!TERM_PATTERN.test(term)) {
    throw new AppError("INVALID_PARAMS", "term 必须形如 2026-2027-1。");
  }
  return term;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberOf(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function requireEhallCode(payload: unknown, action: string): Record<string, unknown> {
  const root = asRecord(payload);
  if (root.code !== undefined && String(root.code) !== "0") {
    throw new AppError("UPSTREAM_UNAVAILABLE", `${action}失败。`);
  }
  return root;
}

async function readJson(response: Response, action: string): Promise<unknown> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new AppError("UPSTREAM_UNAVAILABLE", `${action}失败。`);
  }
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new AppError("UPSTREAM_UNAVAILABLE", `${action}返回的数据过大。`);
  }
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw new AppError("UPSTREAM_UNAVAILABLE", `${action}响应不可读。`, {
      cause: error,
    });
  }
  if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) {
    throw new AppError("UPSTREAM_UNAVAILABLE", `${action}返回的数据过大。`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError("UPSTREAM_UNAVAILABLE", `${action}返回了不可解析的响应。`);
  }
}

async function postForm(
  handle: NjuSessionHandle,
  url: URL,
  fields: Record<string, string>,
  referer: string,
  action: string,
): Promise<Record<string, unknown>> {
  const response = await handle.fetch(url, {
    method: "POST",
    headers: {
      accept: "application/json, text/plain, */*",
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      "x-requested-with": "XMLHttpRequest",
      referer,
    },
    body: new URLSearchParams(fields).toString(),
  });
  return requireEhallCode(await readJson(response, action), action);
}

function displayOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

function booleanOf(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  const text = displayOf(value).trim().toLowerCase();
  if (["1", "true", "是", "通过", "及格"].includes(text)) return true;
  if (["0", "false", "否", "不通过", "不及格"].includes(text)) return false;
  return null;
}

function pageOf(
  payload: unknown,
  preferred: string,
): Record<string, unknown> {
  const datas = asRecord(asRecord(payload).datas);
  const direct = asRecord(datas[preferred]);
  if (Array.isArray(direct.rows)) return direct;
  for (const value of Object.values(datas)) {
    const page = asRecord(value);
    if (Array.isArray(page.rows)) return page;
  }
  const rootRows = asRecord(payload).rows;
  return Array.isArray(rootRows) ? { rows: rootRows } : {};
}

function firstRow(payload: unknown, preferred: string): Record<string, unknown> {
  return asRecord(listOf(pageOf(payload, preferred).rows)[0]);
}

async function fetchPage(
  handle: NjuSessionHandle,
  url: URL,
  fields: Record<string, string>,
  referer: string,
  action: string,
  preferred: string,
): Promise<Record<string, unknown>> {
  const payload = await postForm(handle, url, fields, referer, action);
  return pageOf(payload, preferred);
}

async function fetchAllRows(
  handle: NjuSessionHandle,
  url: URL,
  fields: Record<string, string>,
  referer: string,
  action: string,
  preferred: string,
  pageSize = PAGE_SIZE,
): Promise<unknown[]> {
  const rows: unknown[] = [];
  let totalSize = 0;
  for (let pageNumber = 1; pageNumber <= MAX_PAGES; pageNumber += 1) {
    const page = await fetchPage(
      handle,
      url,
      {
        ...fields,
        pageNumber: String(pageNumber),
        pageSize: String(pageSize),
      },
      referer,
      action,
      preferred,
    );
    const pageRows = listOf(page.rows);
    totalSize = numberOf(page.totalSize);
    rows.push(...pageRows);
    if (
      pageRows.length === 0 ||
      (totalSize > 0 && rows.length >= totalSize) ||
      (totalSize === 0 && pageRows.length < pageSize)
    ) {
      break;
    }
  }
  if (totalSize > 0 && rows.length < totalSize) {
    throw new AppError("UPSTREAM_UNAVAILABLE", `${action}数据不完整。`);
  }
  return rows;
}

async function openAcademicApp(
  handle: NjuSessionHandle,
  url: URL,
  action: string,
): Promise<void> {
  const response = await handle.fetch(url);
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new AppError("UPSTREAM_UNAVAILABLE", `${action}不可用。`);
  }
  await response.body?.cancel().catch(() => undefined);
}

async function changeJwRole(
  handle: NjuSessionHandle,
  base: URL,
  app: string,
  roleId: string,
  referer: string,
  action: string,
): Promise<void> {
  const url = new URL(
    `/jwapp/sys/funauthapp/api/changeAppRole/${app}/${roleId}.do`,
    base,
  );
  const response = await handle.fetch(url, { headers: { referer } });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new AppError("UPSTREAM_UNAVAILABLE", `${action}失败。`);
  }
  await response.body?.cancel().catch(() => undefined);
}

async function setCommonRole(
  handle: NjuSessionHandle,
  base: URL,
  app: string,
  roleId: string,
  referer: string,
  action: string,
): Promise<void> {
  const response = await handle.fetch(new URL(COMMON_ROLE_PATH, base), {
    method: "POST",
    headers: {
      accept: "application/json, text/plain, */*",
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      "x-requested-with": "XMLHttpRequest",
      referer,
    },
    body: new URLSearchParams({ appName: app, roleId }).toString(),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new AppError("UPSTREAM_UNAVAILABLE", `${action}失败。`);
  }
  await response.body?.cancel().catch(() => undefined);
}

function normalizeGrade(row: unknown): Record<string, unknown> {
  const item = asRecord(row);
  return {
    term: displayOf(item.XNXQDM ?? item.XNXQDM_DISPLAY),
    courseId: displayOf(item.KCH),
    courseName: displayOf(item.KCM ?? item.YWKCM),
    credits: numberOf(item.XF),
    category: displayOf(item.KCXZDM_DISPLAY ?? item.KCXZDM),
    score: displayOf(item.ZCJ),
    passed: booleanOf(item.SFJG),
  };
}

function normalizeWarningTerm(row: unknown): Record<string, unknown> {
  const item = asRecord(row);
  return {
    term: displayOf(item.XNXQDM ?? item.XNXQDM_DISPLAY),
    level: displayOf(item.YJJB ?? item.YJJB_DISPLAY),
    result: displayOf(item.SCJLMC ?? item.SCJLDM_DISPLAY ?? item.SCJLDM),
    message: displayOf(item.YJYY ?? item.YJMS ?? item.YJSM ?? item.MSG ?? item.BZ),
  };
}

function normalizeWarningProgress(row: unknown): Record<string, unknown> {
  const item = asRecord(row);
  return {
    term: displayOf(item.XNXQDM ?? item.XNXQDM_DISPLAY),
    courseId: displayOf(item.KCH),
    courseName: displayOf(item.KCM),
    category: displayOf(
      item.KCXZDM_DISPLAY ?? item.KCXZDM ?? item.KCLBDM_DISPLAY ?? item.KCLBDM,
    ),
    credits: numberOf(item.XF),
    score: displayOf(item.ZCJ ?? item.CJ),
    note: displayOf(item.YXBZ ?? item.BZ),
  };
}

function normalizeWarningReview(row: unknown): Record<string, unknown> {
  const item = asRecord(row);
  return {
    programName: displayOf(item.PYFAMC ?? item.PYFAMC_DISPLAY),
    conclusion: displayOf(
      item.SCJLMC ?? item.SCJLDM_DISPLAY ?? item.SCJLDM,
    ),
    message: displayOf(item.YJYY ?? item.YJMS ?? item.YJSM ?? item.YXBZ ?? item.BZ),
    completedCredits: numberOf(item.YHZXF),
    requiredCredits: numberOf(item.YXBXZXF),
    completedRequiredCredits: numberOf(item.YHFABXKCXF),
    missingRequiredCredits: numberOf(item.WXFABXKCXF),
  };
}

interface ProgramRow {
  id: string;
  name: string;
  year: string;
  college: string;
  major: string;
  track: string;
  minCredits: number;
}

function normalizeProgram(row: unknown, fallbackId = ""): ProgramRow {
  const item = asRecord(row);
  return {
    id: displayOf(item.PYFADM) || fallbackId,
    name: displayOf(item.PYFAMC ?? item.PYFAMC_DISPLAY),
    year: displayOf(item.NJDM ?? item.NJDM_DISPLAY),
    college: displayOf(item.DWDM_DISPLAY ?? item.DWDM),
    major: displayOf(item.ZYDM_DISPLAY ?? item.ZYDM),
    track: displayOf(item.XDLXDM_DISPLAY ?? item.XDLXDM),
    minCredits: numberOf(item.ZGKC ?? item.ZDXF ?? item.ZXF),
  };
}

interface ProgramNode {
  id: string;
  parentId: string;
  name: string;
  type: string;
  credits: number;
  description: string;
}

function normalizeProgramNode(row: unknown): ProgramNode {
  const item = asRecord(row);
  return {
    id: displayOf(item.KZH ?? item.KZDM),
    parentId: displayOf(item.FKZH ?? item.FKZDM),
    name: displayOf(item.KZM ?? item.KZMC),
    type: displayOf(
      item.KZLXDM_DISPLAY ?? item.KCLBDM_DISPLAY ?? item.KZLXDM ?? item.KCLBDM,
    ),
    credits: numberOf(item.KCZXF ?? item.ZSXDXF),
    description: displayOf(item.XDYQC ?? item.KCZMS),
  };
}

function normalizeProgramCourse(
  row: unknown,
  nodeId: string,
): Record<string, unknown> {
  const item = asRecord(row);
  return {
    nodeId,
    courseId: displayOf(item.KCH),
    name: displayOf(item.KCM),
    credits: numberOf(item.XF),
    category: displayOf(
      item.KCXZDM_DISPLAY ?? item.KCLBDM_DISPLAY ?? item.KCXZDM ?? item.KCLBDM,
    ),
    semester: displayOf(item.XNXQ ?? item.XDXQ),
    note: displayOf(item.XDYQC ?? item.BZ),
  };
}

function validateProgramId(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const id = value.trim();
  if (!id || id.length > 128) {
    throw new AppError("INVALID_PARAMS", "programId 格式不正确。");
  }
  return id;
}

function optionalText(
  params: Record<string, string>,
  name: string,
  maxLength: number,
): string | undefined {
  const raw = params[name];
  if (raw === undefined) return undefined;
  const value = raw.trim();
  if (!value || value.length > maxLength) {
    throw new AppError("INVALID_PARAMS", `${name} 格式不正确。`);
  }
  return value;
}

function programFilters(params: Record<string, string>): {
  year?: string;
  major?: string;
  name?: string;
} {
  const year = optionalText(params, "year", 4);
  if (year && !YEAR_PATTERN.test(year)) {
    throw new AppError("INVALID_PARAMS", "year 必须为四位年份。");
  }
  return {
    year,
    major: optionalText(params, "major", 100),
    name: optionalText(params, "name", 160),
  };
}

function programQuery(filters: {
  year?: string;
  major?: string;
  name?: string;
}): string {
  const settings: Array<Record<string, string>> = [
    { name: "SFXYSHFA", value: "0", linkOpt: "AND", builder: "equal" },
    { name: "FAZTDM", value: "99", linkOpt: "AND", builder: "equal" },
  ];
  if (filters.year) {
    settings.push({
      name: "NJDM",
      value: filters.year,
      linkOpt: "AND",
      builder: "equal",
    });
  }
  for (const value of [filters.major, filters.name]) {
    if (!value) continue;
    settings.push({
      name: "PYFAMC",
      value,
      linkOpt: "AND",
      builder: "include",
    });
  }
  return JSON.stringify(settings);
}

function parseWeeks(text: string): number[] {
  const weeks = new Set<number>();
  const pattern =
    /(\d{1,2})(?:\s*-\s*(\d{1,2}))?\s*周(?:\s*\(([单双])\))?/g;
  for (const match of text.matchAll(pattern)) {
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : start;
    if (!Number.isInteger(start) || !Number.isInteger(end) || end < start) {
      continue;
    }
    const parity = match[3];
    for (let week = start; week <= end && week <= 60; week += 1) {
      if (parity === "单" && week % 2 === 0) continue;
      if (parity === "双" && week % 2 !== 0) continue;
      weeks.add(week);
    }
  }
  return [...weeks].sort((left, right) => left - right);
}

function splitSegments(value: string): string[] {
  return value
    .split(
      /(?:,|，|;|；|\n)+(?=\s*(?:周[一二三四五六日天]|星期[一二三四五六日天]|自由时间))/,
    )
    .map((segment) => segment.trim())
    .filter(Boolean);
}

interface ParsedSegment {
  location: string;
  weekday: number;
  startSection: number;
  endSection: number;
  weeks: number[];
}

function parseSegment(segment: string): ParsedSegment {
  const day = DAY_PATTERN.exec(segment);
  const range = SECTION_PATTERN.exec(segment);
  const single = SINGLE_SECTION_PATTERN.exec(segment);
  const weekText = WEEKS_PATTERN.exec(segment)?.[0] ?? "";
  let location = segment;
  for (const match of [day?.[0], range?.[0], single?.[0], weekText]) {
    if (match) location = location.replace(match, " ");
  }
  location = location.replace(/^[\s,，;；]+|[\s,，;；]+$/g, "");
  const startSection = range ? Number(range[1]) : single ? Number(single[1]) : 0;
  const endSection = range ? Number(range[2]) : startSection;
  return {
    location,
    weekday: day?.[1] ? (DAY_NUMBERS[day[1]] ?? 0) : 0,
    startSection,
    endSection,
    weeks: parseWeeks(weekText),
  };
}

function normalizeTimetable(rows: unknown[]): unknown {
  const courses: Array<Record<string, unknown>> = [];
  for (const item of rows) {
    const row = asRecord(item);
    const id = stringOf(row.JXBID ?? row.KCH);
    const name = stringOf(row.KCM ?? row.JXBMC);
    const teacher = stringOf(row.SKJS);
    const raw = stringOf(row.ZCXQJCDD);
    const segments = splitSegments(raw);
    const parsed =
      segments.length > 0
        ? segments.map(parseSegment)
        : [
            {
              location: raw,
              weekday: 0,
              startSection: 0,
              endSection: 0,
              weeks: [] as number[],
            },
          ];
    for (const segment of parsed) {
      courses.push({
        id,
        name,
        teacher,
        location: segment.location,
        weekday: segment.weekday,
        startSection: segment.startSection,
        endSection: segment.endSection,
        weeks: segment.weeks,
      });
    }
  }
  return { courses };
}

export interface AcademicAdapterOptions {
  baseUrl: URL | null;
  roleId: string;
  warningRoleId: string;
  programRoleId: string;
  sessions: NjuSessionAccess;
}

export class AcademicAdapter implements DataAdapter {
  readonly namespace = "academic";
  readonly resources = RESOURCES;

  constructor(private readonly options: AcademicAdapterOptions) {}

  async read(context: AdapterReadContext): Promise<unknown> {
    if (!this.options.baseUrl) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "学术数据源尚未配置。");
    }
    switch (context.resource) {
      case "timetable":
        return this.readTimetable(context);
      case "grades":
        return this.readGrades(context);
      case "warnings":
        return this.readWarnings(context);
      case "program":
        return this.readProgram(context);
      case "programs":
        return this.readPrograms(context);
      default:
        throw new AppError("RESOURCE_NOT_FOUND", "数据资源不存在。");
    }
  }

  private async readTimetable(context: AdapterReadContext): Promise<unknown> {
    const base = this.options.baseUrl;
    if (!base) throw new AppError("UPSTREAM_UNAVAILABLE", "学术数据源尚未配置。");
    const term = validateTerm(context.params.term);
    const indexUrl = new URL(INDEX_PATH, base);
    const changeRoleUrl = new URL(
      `/jwapp/sys/funauthapp/api/changeAppRole/wdkb/${this.options.roleId}.do`,
      base,
    );
    const currentTermUrl = new URL(CURRENT_TERM_PATH, base);
    const courseListUrl = new URL(COURSE_LIST_PATH, base);

    return this.options.sessions.withSession(
      context.userId,
      [base.origin],
      async (handle) => {
        const index = await handle.fetch(indexUrl);
        if (!index.ok) {
          await index.body?.cancel().catch(() => undefined);
          throw new AppError("UPSTREAM_UNAVAILABLE", "课表应用不可用。");
        }
        await index.body?.cancel().catch(() => undefined);

        const role = await handle.fetch(changeRoleUrl, {
          headers: { referer: indexUrl.toString() },
        });
        if (!role.ok) {
          await role.body?.cancel().catch(() => undefined);
          throw new AppError("UPSTREAM_UNAVAILABLE", "课表角色切换失败。");
        }
        await role.body?.cancel().catch(() => undefined);

        const selectedTerm =
          term ??
          (await this.currentTerm(
            handle,
            currentTermUrl,
            indexUrl.toString(),
          ));
        const rows = await this.courseRows(
          handle,
          courseListUrl,
          indexUrl.toString(),
          selectedTerm,
        );
        return normalizeTimetable(rows);
      },
    );
  }

  private async readGrades(context: AdapterReadContext): Promise<unknown> {
    const base = this.options.baseUrl;
    if (!base) throw new AppError("UPSTREAM_UNAVAILABLE", "学术数据源尚未配置。");
    const indexUrl = new URL(GRADE_INDEX_PATH, base);
    const listUrl = new URL(GRADE_LIST_PATH, base);
    return this.options.sessions.withSession(
      context.userId,
      [base.origin],
      async (handle) => {
        await openAcademicApp(handle, indexUrl, "成绩查询应用");
        await changeJwRole(
          handle,
          base,
          "cjcx",
          this.options.roleId,
          indexUrl.toString(),
          "成绩查询角色切换",
        );
        const rows = await fetchAllRows(
          handle,
          listUrl,
          {
            querySetting: "[]",
            "*order": "-XNXQDM,+KCH,+KCXZ",
          },
          indexUrl.toString(),
          "读取成绩",
          "cxxscjd",
        );
        return { grades: rows.map(normalizeGrade) };
      },
    );
  }

  private async readWarnings(context: AdapterReadContext): Promise<unknown> {
    const base = this.options.baseUrl;
    if (!base) throw new AppError("UPSTREAM_UNAVAILABLE", "学术数据源尚未配置。");
    const indexUrl = new URL(WARNING_INDEX_PATH, base);
    const termsUrl = new URL(WARNING_TERMS_PATH, base);
    const reviewUrl = new URL(WARNING_REVIEW_PATH, base);
    const progressUrl = new URL(WARNING_PROGRESS_PATH, base);
    return this.options.sessions.withSession(
      context.userId,
      [base.origin],
      async (handle) => {
        await openAcademicApp(handle, indexUrl, "学业预警应用");
        await setCommonRole(
          handle,
          base,
          "xyyj",
          this.options.warningRoleId,
          indexUrl.toString(),
          "学业预警角色切换",
        );
        const terms = await fetchAllRows(
          handle,
          termsUrl,
          {},
          indexUrl.toString(),
          "读取学业预警",
          "cxxsyjpcjg",
        );
        const reviewRows = await fetchAllRows(
          handle,
          reviewUrl,
          {},
          indexUrl.toString(),
          "读取学业审核结果",
          "cxxyyjjsjg",
        );
        const progress = await fetchAllRows(
          handle,
          progressUrl,
          {},
          indexUrl.toString(),
          "读取学业完成进度",
          "cxlbxssj",
        );
        return {
          terms: terms.map(normalizeWarningTerm),
          review: normalizeWarningReview(reviewRows[0]),
          progress: progress.map(normalizeWarningProgress),
        };
      },
    );
  }

  private async readPrograms(context: AdapterReadContext): Promise<unknown> {
    const base = this.options.baseUrl;
    if (!base) throw new AppError("UPSTREAM_UNAVAILABLE", "学术数据源尚未配置。");
    const indexUrl = new URL(PROGRAM_INDEX_PATH, base);
    const filters = programFilters(context.params);
    return this.options.sessions.withSession(
      context.userId,
      [base.origin],
      async (handle) => {
        await openAcademicApp(handle, indexUrl, "培养方案应用");
        await setCommonRole(
          handle,
          base,
          "qxfacx",
          this.options.programRoleId,
          indexUrl.toString(),
          "培养方案角色切换",
        );
        const rows = await this.listPrograms(
          handle,
          base,
          filters,
          indexUrl.toString(),
        );
        return { programs: rows.map((row) => normalizeProgram(row)) };
      },
    );
  }

  private async readProgram(context: AdapterReadContext): Promise<unknown> {
    const base = this.options.baseUrl;
    if (!base) throw new AppError("UPSTREAM_UNAVAILABLE", "学术数据源尚未配置。");
    const programId = validateProgramId(context.params.programId);
    const warningIndexUrl = new URL(WARNING_INDEX_PATH, base);
    const programIndexUrl = new URL(PROGRAM_INDEX_PATH, base);
    return this.options.sessions.withSession(
      context.userId,
      [base.origin],
      async (handle) => {
        let targetId = programId;
        let fallback: ProgramRow | undefined;
        if (!targetId) {
          await openAcademicApp(handle, warningIndexUrl, "学业预警应用");
          await setCommonRole(
            handle,
            base,
            "xyyj",
            this.options.warningRoleId,
            warningIndexUrl.toString(),
            "学业预警角色切换",
          );
          const hints = await this.studentProgramHints(
            handle,
            base,
            warningIndexUrl.toString(),
          );
          await openAcademicApp(handle, programIndexUrl, "培养方案应用");
          await setCommonRole(
            handle,
            base,
            "qxfacx",
            this.options.programRoleId,
            programIndexUrl.toString(),
            "培养方案角色切换",
          );
          const rows = await this.listPrograms(
            handle,
            base,
            { year: hints.year, major: hints.major },
            programIndexUrl.toString(),
          );
          fallback = this.pickCurrentProgram(rows, hints);
          targetId = fallback.id;
        } else {
          await openAcademicApp(handle, programIndexUrl, "培养方案应用");
          await setCommonRole(
            handle,
            base,
            "qxfacx",
            this.options.programRoleId,
            programIndexUrl.toString(),
            "培养方案角色切换",
          );
        }
        if (!targetId) {
          throw new AppError("UPSTREAM_UNAVAILABLE", "未找到当前培养方案。");
        }
        return this.readProgramDetail(
          handle,
          base,
          programIndexUrl.toString(),
          targetId,
          fallback,
        );
      },
    );
  }

  private async studentProgramHints(
    handle: NjuSessionHandle,
    base: URL,
    referer: string,
  ): Promise<{ year: string; major: string }> {
    const payload = await postForm(
      handle,
      new URL(WARNING_STUDENT_PATH, base),
      {},
      referer,
      "读取学生年级专业",
    );
    const row = firstRow(payload, "cxxsjbxx");
    const year = displayOf(row.XZNJ ?? row.NJDM ?? row.NJ).replace(/级$/, "");
    const major = displayOf(row.ZYMC ?? row.ZYDM_DISPLAY ?? row.ZYDM);
    if (!YEAR_PATTERN.test(year) || !major) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "未找到当前学生的年级和专业。");
    }
    return { year, major };
  }

  private async listPrograms(
    handle: NjuSessionHandle,
    base: URL,
    filters: { year?: string; major?: string; name?: string },
    referer: string,
  ): Promise<unknown[]> {
    return fetchAllRows(
      handle,
      new URL(PROGRAM_LIST_PATH, base),
      {
        querySetting: programQuery(filters),
        "*order": "-NJDM,+DWDM,+ZYDM",
      },
      referer,
      "读取培养方案目录",
      "qxpyfacxzl",
    );
  }

  private pickCurrentProgram(
    rows: unknown[],
    hints: { year: string; major: string },
  ): ProgramRow {
    const candidates = rows
      .map((row) => normalizeProgram(row))
      .filter(
        (program) =>
          program.year.replace(/级$/, "") === hints.year &&
          program.name.includes(hints.major),
      );
    const preferred = candidates.filter(
      (program) =>
        program.track.includes("主修") &&
        program.name.startsWith(`${hints.year}级`),
    );
    const selected =
      preferred.length === 1
        ? preferred[0]
        : candidates.length === 1
          ? candidates[0]
          : undefined;
    if (!selected || !selected.id) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "当前培养方案无法唯一确定。");
    }
    return selected;
  }

  private async readProgramDetail(
    handle: NjuSessionHandle,
    base: URL,
    referer: string,
    programId: string,
    fallback?: ProgramRow,
  ): Promise<unknown> {
    const detail = await postForm(
      handle,
      new URL(PROGRAM_DETAIL_PATH, base),
      { PYFADM: programId, pageNumber: "1", pageSize: "1" },
      referer,
      "读取培养方案详情",
    );
    const detailRow = firstRow(detail, "qxpyfacx");
    let program = normalizeProgram(detailRow, programId);
    if (!program.name && fallback) program = fallback;
    if (!program.name) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "培养方案详情为空。");
    }

    const nodeRows = await fetchAllRows(
      handle,
      new URL(PROGRAM_NODES_PATH, base),
      { PYFADM: programId },
      referer,
      "读取培养方案节点",
      "kzcx",
      200,
    );
    const nodes = nodeRows
      .map(normalizeProgramNode)
      .filter((node) => node.id !== "");
    const courses: Array<Record<string, unknown>> = [];
    for (const node of nodes) {
      const courseRows = await fetchAllRows(
        handle,
        new URL(PROGRAM_COURSES_PATH, base),
        { PYFADM: programId, KZH: node.id, "*order": "+KCH" },
        referer,
        "读取培养方案课程",
        "kzkccxnddz",
        200,
      );
      courses.push(
        ...courseRows.map((row) => normalizeProgramCourse(row, node.id)),
      );
    }
    return { program, nodes, courses };
  }

  private async currentTerm(
    handle: NjuSessionHandle,
    url: URL,
    referer: string,
  ): Promise<string> {
    const payload = await postForm(handle, url, {}, referer, "读取当前学期");
    const root = asRecord(payload.datas);
    const page = asRecord(root.dqxnxq);
    const first = asRecord(listOf(page.rows)[0]);
    const term = stringOf(first.DM ?? first.XNXQDM);
    if (!TERM_PATTERN.test(term)) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "课表数据源未返回当前学期。");
    }
    return term;
  }

  private async courseRows(
    handle: NjuSessionHandle,
    url: URL,
    referer: string,
    term: string,
  ): Promise<unknown[]> {
    const querySetting = JSON.stringify([
      {
        name: "XNXQDM",
        value: term,
        linkOpt: "AND",
        builder: "equal",
      },
    ]);
    const rows: unknown[] = [];
    let totalSize = 0;
    for (let pageNumber = 1; pageNumber <= MAX_PAGES; pageNumber += 1) {
      const payload = await postForm(
        handle,
        url,
        {
          XNXQDM: term,
          querySetting,
          pageNumber: String(pageNumber),
          pageSize: String(PAGE_SIZE),
        },
        referer,
        "读取课表",
      );
      const root = asRecord(payload.datas);
      const page = asRecord(root.cxxskclb);
      const pageRows = listOf(page.rows);
      totalSize = numberOf(page.totalSize);
      rows.push(...pageRows);
      if (
        pageRows.length === 0 ||
        (totalSize > 0 && rows.length >= totalSize) ||
        (totalSize === 0 && pageRows.length < PAGE_SIZE)
      ) {
        break;
      }
    }
    if (totalSize > 0 && rows.length < totalSize) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "课表数据不完整。");
    }
    return rows;
  }
}
