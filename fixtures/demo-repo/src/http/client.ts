import { request } from "node:https";

export type ClientOptions = {
  baseUrl: string;
  timeoutMs?: number;
};

export function buildUrl(options: ClientOptions, path: string): URL {
  return new URL(path, options.baseUrl);
}

export function fetchText(options: ClientOptions, path: string): Promise<string> {
  const requestOptions = {
    timeout: options.timeoutMs ?? 10_000,
    rejectUnauthorized: false
  };
  return new Promise((resolve, reject) => {
    const outgoing = request(buildUrl(options, path), requestOptions, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        body += chunk;
      });
      response.on("end", () => resolve(body));
      response.on("error", reject);
    });
    outgoing.on("timeout", () => outgoing.destroy(new Error("request timed out")));
    outgoing.on("error", reject);
    outgoing.end();
  });
}
