import assert from "node:assert/strict";
import test from "node:test";

import { startMcpServer } from "../src/mcp/server.js";

async function postJsonRpc(port, path) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "system_info",
        arguments: {},
      },
    }),
  });

  return {
    status: response.status,
    body: await response.json(),
  };
}

test("MCP JSON-RPC POST works on /mcp and root for tunnel path compatibility", async () => {
  const { httpServer, port } = await startMcpServer();

  try {
    for (const path of ["/mcp", "/"]) {
      const result = await postJsonRpc(port, path);
      assert.equal(result.status, 200);
      assert.equal(result.body.jsonrpc, "2.0");
      assert.equal(result.body.id, 1);
      assert.match(result.body.result.content[0].text, /"platform"/);
    }
  } finally {
    await new Promise((resolve) => httpServer.close(resolve));
  }
});

test("tools/list includes Windows desktop and UI Automation tools", async () => {
  const { httpServer, port } = await startMcpServer();

  try {
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
      }),
    });

    const body = await response.json();
    const names = body.result.tools.map((tool) => tool.name);

    for (const name of [
      "app_launch",
      "app_search",
      "process_list",
      "process_kill",
      "window_list",
      "window_active",
      "ui_tree",
      "ui_find",
      "ui_click",
      "ui_type",
      "ui_read_text",
      "ui_wait",
      "file_share_create",
      "file_share_list",
      "file_share_stop",
      "window_action",
      "key_press",
      "mouse_position",
      "mouse_move",
      "window_click",
      "mouse_drag",
      "desktop_capture_region",
      "desktop_record_start",
      "desktop_record_status",
      "desktop_record_stop",
      "browser_list_installed",
      "browser_open",
      "browser_navigate",
      "browser_read_text",
      "browser_click",
      "browser_type",
      "browser_screenshot",
      "browser_close",
    ]) {
      assert.equal(names.includes(name), true, `${name} should be listed`);
    }
  } finally {
    await new Promise((resolve) => httpServer.close(resolve));
  }
});
