import { ApiError } from "./ApiError";

export class ApiClientBase {
  constructor(private readonly basePath: string) { }

  protected async get<T>(path: string): Promise<T> {
    const response = await fetch(this.formatUrl(path), {
      headers: {
        "Accept": "application/json"
      }
    });

    if (!response.ok) {
      await this.handleErrorResponse(response);
    }

    return response.json() as Promise<T>;
  }
  public post<T>(path: string, body: object): Promise<T> {
    return this.fetch('POST', path, body);
  }

  protected getPlain(path: string): Promise<string> {
    return this.plain(path, { headers: { "Accept": "text/plain" } });
  }

  protected postPlain(path: string, body: object): Promise<string> {
    return this.plain(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "text/plain" },
      body: JSON.stringify(body)
    });
  }

  private async plain(path: string, init: RequestInit): Promise<string> {
    const response = await fetch(this.formatUrl(path), init);

    if (!response.ok) {
      await this.handleErrorResponse(response);
    }

    return response.text();
  }

  private async fetch<T>(method: string, path: string, body: object): Promise<T> {
    const url = this.formatUrl(path);

    const response = await fetch(url, {
      method: method,
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      await this.handleErrorResponse(response);
    }

    const contentType = response.headers.get("content-type");
    if (contentType && contentType.indexOf("application/json") !== -1) {
      return response.json();
    }
    return undefined as T;
  }

  /**
   * POST that only needs the status. The body of a successful response is not read.
   * keepalive lets the request finish after the page is closed or navigated away.
   * A request without an answer after timeoutMs is aborted.
   */
  protected async postForStatus(path: string, body: object, timeoutMs: number | null): Promise<void> {
    const controller = timeoutMs && timeoutMs > 0 && typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs as number) : null;
    try {
      const response = await fetch(this.formatUrl(path), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json"
        },
        body: JSON.stringify(body),
        keepalive: true,
        signal: controller ? controller.signal : undefined
      });

      if (!response.ok) {
        await this.handleErrorResponse(response);
      }
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

  private formatUrl(path: string): string {
    return `${this.basePath}/${path.replace(/^\//, '')}`;
  }

  private async handleErrorResponse(response: Response): Promise<never> {
    const contentType = response.headers.get("content-type");

    if (contentType && contentType.includes("application/json")) {
      try {
        const errorData = await response.json();

        // Check if it's a validation error response
        if (errorData.title && errorData.errors && response.status === 400) {
          // Format validation errors into a readable message
          const errorMessages: string[] = [];

          for (const [property, messages] of Object.entries(errorData.errors)) {
            if (Array.isArray(messages)) {
              messages.forEach(message => {
                const propertyName = property === "_" ? "General" : property;
                errorMessages.push(`${propertyName}: ${message}`);
              });
            }
          }

          throw new ApiError(errorMessages.join("; "), response.status);
        }

        // Handle other JSON error responses
        if (errorData.title) {
          throw new ApiError(errorData.title, response.status);
        }

        throw new ApiError(`HTTP request failed: ${response.status}`, response.status);
      } catch (parseError) {
        if (parseError instanceof ApiError) {
          throw parseError;
        }

        throw new ApiError(`HTTP request failed: ${response.status}`, response.status);
      }
    } else {
      // Handle non-JSON error responses
      const errorText = await response.text();
      throw new ApiError(errorText || `HTTP request failed: ${response.status}`, response.status);
    }
  }
}
