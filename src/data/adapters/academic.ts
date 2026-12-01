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
  sessions: NjuSessionAccess;
}

export class AcademicAdapter implements DataAdapter {
  readonly namespace = "academic";
  readonly resources = RESOURCES;

  constructor(private readonly options: AcademicAdapterOptions) {}

  async read(context: AdapterReadContext): Promise<unknown> {
    if (context.resource !== "timetable") {
      throw new AppError("RESOURCE_NOT_FOUND", "数据资源不存在。");
    }
    if (!this.options.baseUrl) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "课表数据源尚未配置。");
    }
    const term = validateTerm(context.params.term);
    const base = this.options.baseUrl;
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
