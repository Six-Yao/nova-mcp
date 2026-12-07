import {
  AppError,
  type DataResourceDescriptor,
  type NjuSessionAccess,
  type NjuSessionHandle,
} from "../../core/api.js";
import type { AdapterReadContext, DataAdapter } from "../registry.js";

const WORKSTUDY_SCOPE = "nju-workstudy:read";
const INDEX_PATH = "/xsfw/sys/qgzxapp/*default/index.do";
const OPPORTUNITIES_PATH =
  "/xsfw/sys/qgzxapp/modules/qgzx/studentApplyJob/queryCanApplyJobs.do";
const APPLICATIONS_PATH =
  "/xsfw/sys/qgzxapp/modules/qgzx/studentApplyJob/queryStudentApplyRecord.do";
const PLACEMENTS_PATH =
  "/xsfw/sys/qgzxapp/modules/qgzx/studentApplyJob/queryStudentJobs.do";
const SALARY_PATH =
  "/xsfw/sys/qgzxapp/modules/qgzx/studentApplyJob/queryStudentJobSalary.do";
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export const RESOURCES: readonly DataResourceDescriptor[] = [
  {
    namespace: "workstudy",
    resource: "opportunities",
    schema: "nju.workstudy.opportunities",
    version: 1,
    scope: WORKSTUDY_SCOPE,
    params: [],
    description: "勤工助学岗位目录",
    dataExample: {
      jobs: [
        {
          id: "example-job",
          title: "示例岗位",
          unit: "示例单位",
          type: "长期岗位",
          salary: "25/小时",
          location: "示例地点",
          workTime: "2026-09-01 - 2027-06-30",
          applicants: 0,
          accepted: 0,
          demand: 1,
          full: false,
          available: true,
        },
      ],
    },
    schemaFields: [
      { path: "jobs[]", type: "object[]", description: "当前可申请岗位。" },
      { path: "jobs[].id", type: "string", description: "岗位标识。" },
      { path: "jobs[].title", type: "string", description: "岗位名称。" },
      { path: "jobs[].unit", type: "string", description: "用工单位。" },
      { path: "jobs[].type", type: "string", description: "岗位类型。" },
      { path: "jobs[].salary", type: "string", description: "薪资标准。" },
      { path: "jobs[].location", type: "string", description: "工作地点。" },
      { path: "jobs[].workTime", type: "string", description: "工作时间。" },
      {
        path: "jobs[].full",
        type: "boolean|null",
        description: "是否已招满；无法判断时为 null。",
      },
    ],
  },
  {
    namespace: "workstudy",
    resource: "applications",
    schema: "nju.workstudy.applications",
    version: 1,
    scope: WORKSTUDY_SCOPE,
    params: [],
    description: "勤工助学申请记录",
    dataExample: {
      applications: [
        {
          id: "example-application",
          appliedAt: "2026-09-01 10:00:00",
          reason: "",
          adjustment: "服从调剂",
          jobs: [
            {
              id: "example-job",
              title: "示例岗位",
              unit: "示例单位",
              status: "审核通过",
            },
          ],
        },
      ],
    },
    schemaFields: [
      { path: "applications[]", type: "object[]", description: "当前用户的申请批次。" },
      { path: "applications[].id", type: "string", description: "申请批次标识。" },
      { path: "applications[].appliedAt", type: "string", description: "申请时间。" },
      { path: "applications[].jobs[]", type: "object[]", description: "批次内岗位及状态。" },
    ],
  },
  {
    namespace: "workstudy",
    resource: "placements",
    schema: "nju.workstudy.placements",
    version: 1,
    scope: WORKSTUDY_SCOPE,
    params: [],
    description: "勤工助学在岗与薪酬记录",
    dataExample: {
      placements: [
        {
          id: "example-placement",
          title: "示例岗位",
          unit: "示例单位",
          status: "在岗",
          startDate: "2026-09-01",
          endDate: "",
          totalPaid: 0,
          payments: [
            {
              period: "2026-09",
              amount: 0,
              hours: 0,
              rate: 0,
            },
          ],
        },
      ],
    },
    schemaFields: [
      { path: "placements[]", type: "object[]", description: "当前用户的在岗记录。" },
      { path: "placements[].id", type: "string", description: "在岗记录标识。" },
      { path: "placements[].totalPaid", type: "number", description: "累计实发金额。" },
      { path: "placements[].payments[]", type: "object[]", description: "按月薪酬明细。" },
    ],
  },
];

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function displayOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

function numberOf(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function booleanOf(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  const text = displayOf(value).trim().toLowerCase();
  if (["1", "true", "是"].includes(text)) return true;
  if (["0", "false", "否"].includes(text)) return false;
  return null;
}

function requireEhallCode(
  payload: unknown,
  action: string,
): Record<string, unknown> {
  const root = asRecord(payload);
  if (root.code !== undefined && String(root.code) !== "0") {
    throw new AppError("UPSTREAM_UNAVAILABLE", `${action}失败。`);
  }
  return root;
}

async function readJson(response: Response, action: string): Promise<unknown> {
  const text = await readText(response, action);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError("UPSTREAM_UNAVAILABLE", `${action}返回了不可解析的响应。`);
  }
}

async function readText(response: Response, action: string): Promise<string> {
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
  return text;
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

function pageOf(
  payload: unknown,
  preferred: string,
): Record<string, unknown> {
  const root = asRecord(payload);
  const datas = asRecord(root.datas);
  const direct = asRecord(datas[preferred]);
  if (Array.isArray(direct.rows)) return direct;
  for (const value of Object.values(datas)) {
    const page = asRecord(value);
    if (Array.isArray(page.rows)) return page;
  }
  return Array.isArray(root.rows) ? { rows: root.rows } : {};
}

async function fetchAllRows(
  handle: NjuSessionHandle,
  url: URL,
  fields: Record<string, string>,
  referer: string,
  action: string,
  preferred: string,
): Promise<unknown[]> {
  const rows: unknown[] = [];
  let totalSize = 0;
  for (let pageNumber = 1; pageNumber <= MAX_PAGES; pageNumber += 1) {
    const payload = await postForm(
      handle,
      url,
      {
        ...fields,
        querySetting: "[]",
        pageNumber: String(pageNumber),
        pageSize: String(PAGE_SIZE),
      },
      referer,
      action,
    );
    const page = pageOf(payload, preferred);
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
    throw new AppError("UPSTREAM_UNAVAILABLE", `${action}数据不完整。`);
  }
  return rows;
}

function appUserId(html: string): string {
  const marker = "var pageMeta =";
  const start = html.indexOf(marker);
  if (start < 0) {
    throw new AppError("UPSTREAM_UNAVAILABLE", "勤工助学应用未返回当前用户。");
  }
  const scriptEnd = html.indexOf("</script>", start);
  const metadata = html.slice(start, scriptEnd < 0 ? undefined : scriptEnd);
  const match = /"userId"\s*:\s*"([A-Za-z0-9_-]{1,64})"/.exec(metadata);
  if (!match?.[1]) {
    throw new AppError("UPSTREAM_UNAVAILABLE", "勤工助学应用未返回当前用户。");
  }
  return match[1];
}

async function openApp(handle: NjuSessionHandle, url: URL): Promise<string> {
  const response = await handle.fetch(url);
  const html = await readText(response, "勤工助学应用");
  return appUserId(html);
}

function normalizeOpportunity(row: unknown): Record<string, unknown> {
  const item = asRecord(row);
  const full = booleanOf(item.SFYZM ?? item.SFYM);
  const start = displayOf(item.GZKSRQ);
  const end = displayOf(item.GZJSRQ);
  return {
    id: displayOf(item.WID ?? item.GWID ?? item.ID ?? item.GWDM),
    title: displayOf(item.GWMC ?? item.GWMC_DISPLAY),
    unit: displayOf(item.DWMC ?? item.DWMC_DISPLAY),
    type: displayOf(
      item.GWLXDM_DISPLAY ?? item.GWLXMC ?? item.GWLXDM ?? item.GWLX,
    ),
    salary: displayOf(item.BCBZ ?? item.BCBZ_DISPLAY ?? item.XZ),
    location: displayOf(
      item.GZDD ?? item.GZDD_DISPLAY ?? item.GZDDMC ?? item.XQMC,
    ),
    workTime:
      displayOf(item.GZSJ ?? item.GZSJ_DISPLAY) ||
      [start, end].filter(Boolean).join(" - "),
    applicants: numberOf(item.SQRS ?? item.YBMCS ?? item.SQRS_DISPLAY),
    accepted: numberOf(item.YGRS ?? item.TGRS ?? item.TGYRS ?? item.LQRS),
    demand: numberOf(item.XQRS ?? item.XQRS_DISPLAY),
    full,
    available: full === null ? null : !full,
  };
}

function normalizeApplications(rows: unknown[]): Record<string, unknown> {
  const groups = new Map<string, Record<string, unknown>>();
  for (const [index, raw] of rows.entries()) {
    const item = asRecord(raw);
    const id =
      displayOf(item.SQBH ?? item.SQID ?? item.APPLYID) ||
      `application-${index + 1}`;
    let group = groups.get(id);
    if (!group) {
      group = {
        id,
        appliedAt: displayOf(item.SQRQ ?? item.SQSJ ?? item.APPLYTIME),
        reason: displayOf(item.SQLY),
        adjustment: displayOf(
          item.SFTJ_DISPLAY ?? item.SFTJMC ?? item.SFTJ,
        ),
        jobs: [],
      };
      groups.set(id, group);
    }
    const title = displayOf(item.GWMC ?? item.GWMC_DISPLAY);
    const unit = displayOf(item.DWMC ?? item.DWMC_DISPLAY);
    const jobId = displayOf(item.GWDM ?? item.WID ?? item.GWID ?? item.SQGWID);
    if (jobId || title || unit) {
      (group.jobs as Array<Record<string, unknown>>).push({
        id: jobId || title,
        title,
        unit,
        status: displayOf(
          item.SHZT_DISPLAY ?? item.SHZTMC ?? item.SHZT,
        ),
      });
    }
  }
  return { applications: [...groups.values()] };
}

function normalizePayment(row: unknown): Record<string, unknown> {
  const item = asRecord(row);
  return {
    period: displayOf(
      item.FQYF ?? item.FFYF ?? item.YF ?? item.XNXQDM_DISPLAY ?? item.XNXQDM,
    ),
    amount: numberOf(item.SFJE ?? item.JSJE ?? item.JE ?? item.YFFJE),
    hours: numberOf(item.GS ?? item.XS ?? item.GSSJ),
    rate: numberOf(item.BCBZ ?? item.XZ),
  };
}

function normalizePlacements(
  placementRows: unknown[],
  salaryRowsByPlacement: unknown[][],
): Record<string, unknown> {
  const placements = placementRows.map((raw, index) => {
    const item = asRecord(raw);
    const payments = (salaryRowsByPlacement[index] ?? []).map(normalizePayment);
    const directTotal = numberOf(
      item.YHXCE ?? item.LJFFJE ?? item.YFFJE ?? item.SFJE,
    );
    return {
      id:
        displayOf(item.SGBH ?? item.SQBH ?? item.GWDM ?? item.WID ?? item.SQID) ||
        `placement-${index + 1}`,
      title: displayOf(item.GWMC ?? item.GWMC_DISPLAY),
      unit: displayOf(item.DWMC ?? item.DWMC_DISPLAY),
      status: displayOf(
        item.ZGZT_DISPLAY ??
          item.ZGZTMC ??
          item.ZGZT ??
          item.SHZT_DISPLAY ??
          item.SHZTMC ??
          item.SHZT,
      ),
      startDate: displayOf(item.GZKSRQ ?? item.KSRQ),
      endDate: displayOf(item.GZJSRQ ?? item.JSRQ),
      totalPaid:
        payments.length > 0
          ? payments.reduce((sum, payment) => sum + numberOf(payment.amount), 0)
          : directTotal,
      payments,
    };
  });
  return { placements };
}

function placementIdentifiers(row: Record<string, unknown>): Record<string, string> {
  const fields: Record<string, string> = {};
  const sqbh = displayOf(row.SQBH ?? row.SQID ?? row.APPLYID);
  const sgbh = displayOf(row.SGBH);
  const gwdm = displayOf(row.GWDM ?? row.GWID ?? row.WID);
  if (sqbh) fields.SQBH = sqbh;
  if (sgbh) fields.SGBH = sgbh;
  if (gwdm) fields.GWDM = gwdm;
  return fields;
}

export interface WorkstudyAdapterOptions {
  baseUrl: URL | null;
  sessions: NjuSessionAccess;
}

export class WorkstudyAdapter implements DataAdapter {
  readonly namespace = "workstudy";
  readonly resources = RESOURCES;

  constructor(private readonly options: WorkstudyAdapterOptions) {}

  async read(context: AdapterReadContext): Promise<unknown> {
    const base = this.options.baseUrl;
    if (!base) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "勤工助学数据源尚未配置。");
    }
    if (!["opportunities", "applications", "placements"].includes(context.resource)) {
      throw new AppError("RESOURCE_NOT_FOUND", "数据资源不存在。");
    }
    const indexUrl = new URL(INDEX_PATH, base);
    return this.options.sessions.withSession(
      context.userId,
      [base.origin],
      async (handle) => {
        const studentId = await openApp(handle, indexUrl);
        const identity = { XSBH: studentId };
        const referer = indexUrl.toString();
        if (context.resource === "opportunities") {
          const rows = await fetchAllRows(
            handle,
            new URL(OPPORTUNITIES_PATH, base),
            identity,
            referer,
            "读取可申请岗位",
            "queryCanApplyJobs",
          );
          return { jobs: rows.map(normalizeOpportunity) };
        }
        if (context.resource === "applications") {
          const rows = await fetchAllRows(
            handle,
            new URL(APPLICATIONS_PATH, base),
            identity,
            referer,
            "读取勤工助学申请记录",
            "queryStudentApplyRecord",
          );
          return normalizeApplications(rows);
        }
        const placementRows = await fetchAllRows(
          handle,
          new URL(PLACEMENTS_PATH, base),
          identity,
          referer,
          "读取在岗记录",
          "queryStudentJobs",
        );
        const salaryRowsByPlacement: unknown[][] = [];
        for (const row of placementRows) {
          const salaryRows = await fetchAllRows(
            handle,
            new URL(SALARY_PATH, base),
            { ...identity, ...placementIdentifiers(asRecord(row)) },
            referer,
            "读取薪酬明细",
            "queryStudentJobSalary",
          );
          salaryRowsByPlacement.push(salaryRows);
        }
        return normalizePlacements(placementRows, salaryRowsByPlacement);
      },
    );
  }
}
