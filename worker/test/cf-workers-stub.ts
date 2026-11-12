// `cloudflare:workers` only exists inside workerd. The OAuth provider imports it at load time; tests never construct it.
export class WorkerEntrypoint {}
