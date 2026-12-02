import { createServer, type Server } from "node:http";

const longTitle = "A very long reference title about typographic rhythm, motion, and careful spacing ".repeat(12);

export async function startFixtureServer(): Promise<{ base: string; previewStats: () => { requests: number; peak: number }; close: () => Promise<void> }> {
  let activePreviews = 0;
  let peak = 0;
  let requests = 0;
  const server: Server = createServer((request, response) => {
    const path = new URL(request.url || "/", "http://localhost").pathname;
    if (path === "/embedded-selection" || path === "/two-embedded-selections") {
      const port = String(request.headers.host).split(":").at(-1);
      response.writeHead(200, { "content-type": "text/html" });
      response.end(`<!doctype html><html><head><title>Embedded selection host</title></head>
        <body><h1>The parent page</h1><iframe title="Embedded app" width="900" height="700"
          src="http://localhost:${port}/selection-content"></iframe>
          ${path === "/two-embedded-selections" ? `<iframe title="Second embedded app" width="900" height="700"
            src="http://localhost:${port}/selection-content"></iframe>` : ""}</body></html>`);
      return;
    }
    if (path === "/selection-content") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(`<!doctype html><html><head><title>Embedded application</title></head><body>
        <p id="passage" tabindex="0">The selected passage lives inside a separate application frame.</p>
        <textarea aria-label="Draft">A selected part of the editable draft should also be saved.</textarea>
        <input type="text" aria-label="Reference" value="Selected reference input">
        <input type="password" aria-label="Password" value="never capture this selection">
        </body></html>`);
      return;
    }
    if (path === "/slow-preview.png") {
      requests++;
      activePreviews++;
      peak = Math.max(peak, activePreviews);
      setTimeout(() => {
        response.writeHead(200, { "content-type": "image/png" });
        response.end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlAIf0AAAAASUVORK5CYII=", "base64"));
        activePreviews--;
      }, 120);
      return;
    }
    if (path === "/preview.png") {
      response.writeHead(200, { "content-type": "image/png" });
      response.end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlAIf0AAAAASUVORK5CYII=", "base64"));
      return;
    }
    // Download vectors: a GET that returns an attachment (even with an HTML content-type), a binary
    // octet-stream download, and a redirect that lands on an attachment. The backfill helper must
    // refuse all of these without ever writing a file.
    if (path === "/download-file") {
      response.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="reference.bin"' });
      response.end(Buffer.from("not an html page but a downloadable binary payload"));
      return;
    }
    if (path === "/attachment-page") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-disposition": 'attachment; filename="saved.html"' });
      response.end("<!doctype html><html><head><title>Attachment</title></head><body><h1>Attachment</h1></body></html>");
      return;
    }
    if (path === "/redirect-to-attachment") {
      response.writeHead(302, { location: "/download-file" });
      response.end();
      return;
    }
    if (path === "/missing-mime-download") {
      response.writeHead(200);
      response.end(Buffer.from("%PDF-1.7\nbinary attachment without a MIME header"));
      return;
    }
    if (path === "/redirect-html") {
      response.writeHead(302, { location: "/CaseSensitiveLanding" });
      response.end();
      return;
    }
    if (path === "/never-response") {
      request.on("close", () => response.destroy());
      return;
    }
    if (path === "/script-frame-download") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end('<!doctype html><html><body><h1>A safe static reference</h1><iframe src="/download-file"></iframe><script>location.href="/download-file"</script></body></html>');
      return;
    }
    if (path === "/broken.ico" || path === "/missing.png") {
      response.writeHead(404);
      response.end();
      return;
    }
    const title = path === "/long-title" ? longTitle : path === "/no-preview" ? "A page with no preview" : path === "/broken-preview" ? "A page with a broken preview" : path === "/huge" ? "An enormously tall page" : path === "/blocked-frame" ? "Framing is blocked" : path.startsWith("/slow/") ? `Delayed image reference ${path.split("/").at(-1)}` : "Visual reference";
    const preview = path === "/no-preview" ? "" : `<meta property="og:image" content="${path.startsWith("/slow/") ? "/slow-preview.png" : path === "/broken-preview" ? "/missing.png" : "/preview.png"}"><meta name="description" content="A carefully composed visual reference">`;
    const favicon = path === "/broken-favicon" ? '<link rel="icon" href="/broken.ico">' : "";
    const body = path === "/huge" ? "<p>Long form reference content</p>".repeat(3000) : "<p>A small fragment worth remembering and searching for.</p>";
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      ...(path === "/blocked-frame" ? { "x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'" } : {}),
      ...(path === "/trusted-types" ? { "content-security-policy": "require-trusted-types-for 'script'" } : {})
    });
    response.end(`<!doctype html><html><head><title>${title}</title><meta property="og:site_name" content="Visual Fixture">${preview}${favicon}</head><body><h1>${title}</h1>${body}</body></html>`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture server did not bind.");
  return {
    base: `http://127.0.0.1:${address.port}`,
    previewStats: () => ({ requests, peak }),
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}
