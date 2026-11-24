import net from 'node:net';

/**
 * Dynamically allocates a single ephemeral TCP port bound on `host` (R4).
 * Never fails if default dev ports (3000-3003) are occupied and never touches
 * unrelated processes.
 */
export function allocateFreePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', (err) => {
      server.close(() => reject(err));
    });
    server.listen(0, host, () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to acquire ephemeral TCP port')));
        return;
      }
      const port = address.port;
      server.close((closeErr) => {
        if (closeErr) {
          reject(closeErr);
        } else {
          resolve(port);
        }
      });
    });
  });
}

/**
 * Allocates `count` guaranteed-distinct free TCP ports by holding all temporary
 * sockets open simultaneously before releasing them.
 */
export async function allocateDistinctPorts(count: number, host = '127.0.0.1'): Promise<number[]> {
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError(`count must be a non-negative integer, received ${count}`);
  }
  if (count === 0) return [];

  const servers: net.Server[] = [];
  const ports: number[] = [];

  try {
    for (let i = 0; i < count; i += 1) {
      const { server, port } = await new Promise<{ server: net.Server; port: number }>((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', (err) => {
          srv.close(() => reject(err));
        });
        srv.listen(0, host, () => {
          const addr = srv.address();
          if (!addr || typeof addr === 'string') {
            srv.close(() => reject(new Error('Failed to acquire ephemeral TCP port')));
            return;
          }
          resolve({ server: srv, port: addr.port });
        });
      });
      servers.push(server);
      ports.push(port);
    }
    return ports;
  } finally {
    await Promise.all(
      servers.map(
        (srv) =>
          new Promise<void>((resolve) => {
            srv.close(() => resolve());
          })
      )
    );
  }
}

export function buildLocalUrl(port: number, urlPath = '', host = 'localhost'): string {
  const normalizedPath = urlPath && !urlPath.startsWith('/') ? `/${urlPath}` : urlPath;
  return `http://${host}:${port}${normalizedPath}`;
}

export function buildCorsOrigins(ports: number[]): string {
  const origins: string[] = [];
  for (const port of ports) {
    origins.push(`http://localhost:${port}`);
    origins.push(`http://127.0.0.1:${port}`);
  }
  return origins.join(',');
}
