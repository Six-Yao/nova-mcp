import {
  AppError,
  type DataResourceDescriptor,
  type NjuSessionAccess,
} from "../../core/api.js";
import type { AdapterReadContext, DataAdapter } from "../registry.js";

const TERM_PATTERN = /^\d{4}-\d{4}-[12]$/;

function resource(
  name: string,
  schema: string,
  description: string,
  params: string[],
): DataResourceDescriptor {
  return {
    namespace: "academic",
    resource: name,
    schema,
    version: 1,
    scope: "nju-academic:read",
    params,
    description,
  };
}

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

function numberOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function numberOfOrZero(value: unknown): number {
  return numberOf(value) ?? 0;
}

function normalizeTimetable(payload: unknown): unknown {
  const root = asRecord(payload);
  const items = listOf(root.courses ?? root.data ?? root.items);
  return {
    courses: items.map((item) => {
      const course = asRecord(item);
      return {
        id: stringOf(course.id ?? course.courseId ?? course.code),
        name: stringOf(course.name ?? course.courseName ?? course.title),
        teacher: stringOf(course.teacher ?? course.instructor),
        location: stringOf(course.location ?? course.classroom ?? course.place),
        weekday: numberOfOrZero(course.weekday ?? course.dayOfWeek),
        startSection: numberOfOrZero(course.startSection ?? course.start),
        endSection: numberOfOrZero(course.endSection ?? course.end),
        weeks: listOf(course.weeks).map(numberOfOrZero),
      };
    }),
  };
}

function normalizeExams(payload: unknown): unknown {
  const root = asRecord(payload);
  return {
    exams: listOf(root.exams ?? root.items ?? root.data ?? root.records).map((item) => {
      const exam = asRecord(item);
      return {
        courseId: stringOf(exam.courseId ?? exam.id ?? exam.code),
        courseName: stringOf(exam.courseName ?? exam.name ?? exam.title),
        date: stringOf(exam.date ?? exam.examDate),
        startTime: stringOf(exam.startTime ?? exam.start),
        endTime: stringOf(exam.endTime ?? exam.end),
        location: stringOf(exam.location ?? exam.place ?? exam.classroom),
        seat: stringOf(exam.seat ?? exam.seatNumber),
      };
    }),
  };
}

function normalizeGrades(payload: unknown): unknown {
  const root = asRecord(payload);
  return {
    grades: listOf(root.grades ?? root.items ?? root.data ?? root.records).map((item) => {
      const grade = asRecord(item);
      return {
        courseId: stringOf(grade.courseId ?? grade.id ?? grade.code),
        courseName: stringOf(grade.courseName ?? grade.name ?? grade.title),
        credit: numberOf(grade.credit ?? grade.credits),
        score: numberOf(grade.score ?? grade.grade),
        gradePoint: numberOf(grade.gradePoint ?? grade.gpa),
        term: stringOf(grade.term ?? grade.semester),
      };
    }),
  };
}

export interface AcademicAdapterOptions {
  baseUrl: URL | null;
  sessions: NjuSessionAccess;
}

export class AcademicAdapter implements DataAdapter {
  readonly namespace = "academic";
  readonly resources = [
    resource("timetable", "nju.academic.timetable", "课程表", ["term"]),
    resource("exams", "nju.academic.exams", "考试安排", ["term"]),
    resource("grades", "nju.academic.grades", "成绩", ["term"]),
  ];

  constructor(private readonly options: AcademicAdapterOptions) {}

  async read(context: AdapterReadContext): Promise<unknown> {
    if (!this.options.baseUrl) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "学术数据源尚未配置。");
    }
    const term = validateTerm(context.params.term);
    const path =
      context.resource === "timetable"
        ? "/api/timetable"
        : context.resource === "exams"
          ? "/api/exams"
          : context.resource === "grades"
            ? "/api/grades"
            : null;
    if (!path) throw new AppError("RESOURCE_NOT_FOUND", "数据资源不存在。");

    return this.options.sessions.withSession(
      context.userId,
      this.options.baseUrl.origin,
      async (handle) => {
        const url = new URL(path, this.options.baseUrl!);
        if (term) url.searchParams.set("term", term);
        const response = await handle.fetch(url, {
          headers: { accept: "application/json" },
        });
        if (!response.ok) {
          throw new AppError("UPSTREAM_UNAVAILABLE", "学术数据源不可用。");
        }
        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          throw new AppError("UPSTREAM_UNAVAILABLE", "学术数据源返回了不可解析的响应。");
        }
        return context.resource === "timetable"
          ? normalizeTimetable(payload)
          : context.resource === "exams"
            ? normalizeExams(payload)
            : normalizeGrades(payload);
      },
    );
  }
}
