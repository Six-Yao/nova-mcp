import {
  AppError,
  isValidScope,
  type DataResourceDescriptor,
} from "../core/api.js";

export interface AdapterReadContext {
  userId: string;
  resource: string;
  params: Record<string, string>;
}

export interface DataAdapter {
  readonly namespace: string;
  readonly resources: ReadonlyArray<DataResourceDescriptor>;
  read(context: AdapterReadContext): Promise<unknown>;
}

const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export class DataRegistry {
  private readonly adapters = new Map<string, DataAdapter>();
  private readonly resources = new Map<string, DataResourceDescriptor>();

  constructor(adapters: DataAdapter[] = []) {
    for (const adapter of adapters) this.register(adapter);
  }

  register(adapter: DataAdapter): void {
    if (!NAME_PATTERN.test(adapter.namespace)) {
      throw new Error("invalid data namespace");
    }
    if (this.adapters.has(adapter.namespace)) {
      throw new Error(`duplicate data namespace: ${adapter.namespace}`);
    }
    for (const resource of adapter.resources) {
      if (!NAME_PATTERN.test(resource.resource)) {
        throw new Error(`invalid resource name: ${resource.resource}`);
      }
      if (!isValidScope(resource.scope)) {
        throw new Error(`invalid resource scope: ${resource.scope}`);
      }
      if (!Number.isInteger(resource.version) || resource.version < 1) {
        throw new Error(`invalid schema version for ${resource.resource}`);
      }
      if (new Set(resource.params).size !== resource.params.length) {
        throw new Error(`duplicate resource params for ${resource.resource}`);
      }
      const key = this.key(adapter.namespace, resource.resource);
      if (this.resources.has(key)) {
        throw new Error(`duplicate data resource: ${key}`);
      }
      this.resources.set(key, { ...resource, namespace: adapter.namespace });
    }
    this.adapters.set(adapter.namespace, adapter);
  }

  list(grantedScopes: string[]): DataResourceDescriptor[] {
    const granted = new Set(grantedScopes);
    return [...this.resources.values()]
      .filter((resource) => granted.has(resource.scope))
      .sort(
        (left, right) =>
          left.namespace.localeCompare(right.namespace) ||
          left.resource.localeCompare(right.resource),
      );
  }

  scopes(): string[] {
    return [
      ...new Set([...this.resources.values()].map((resource) => resource.scope)),
    ].sort();
  }

  resolve(
    namespace: string,
    resource: string,
  ): { adapter: DataAdapter; descriptor: DataResourceDescriptor } {
    const key = this.key(namespace, resource);
    const descriptor = this.resources.get(key);
    const adapter = this.adapters.get(namespace);
    if (!descriptor || !adapter) {
      throw new AppError("RESOURCE_NOT_FOUND", "数据资源不存在。");
    }
    return { adapter, descriptor };
  }

  private key(namespace: string, resource: string): string {
    return `${namespace}/${resource}`;
  }
}
