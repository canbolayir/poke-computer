# Tools

Poke Computer exposes Windows-focused MCP tools.

## Core

| Tool | Purpose |
|------|---------|
| `run_command` | Run a PowerShell command or Windows executable. |
| `network_speed` | Measure download and upload speed. |
| `system_info` | Return hostname, platform, architecture, memory, uptime, and Node version. |

## Files

| Tool | Purpose |
|------|---------|
| `read_file` | Read text from a local file. |
| `read_image` | Read an image or binary file as base64. |
| `write_file` | Write text to a local file. |
| `list_directory` | List files and folders. |
| `file_share_create` | Create a temporary remote file link. |
| `file_share_list` | List active temporary file links. |
| `file_share_stop` | Stop a temporary file link. |

## Desktop

| Tool | Purpose |
|------|---------|
| `take_screenshot` | Capture the Windows desktop to a file. |
| `desktop_screenshot` | Capture and return the desktop image. |
| `desktop_capture_region` | Capture a screen or window-relative region. |
| `desktop_record_start` | Start an MP4 screen recording through ffmpeg. |
| `desktop_record_status` | Check recording status. |
| `desktop_record_stop` | Stop recording and optionally create a share link. |

## Apps, Windows, and Input

| Tool | Purpose |
|------|---------|
| `app_launch` | Launch an app, executable, folder, document, or URL. |
| `app_search` | Search installed apps and shortcuts. |
| `process_list` | List running processes. |
| `process_kill` | Close or kill a process. |
| `window_list` | List visible desktop windows. |
| `window_active` | Return foreground window and cursor position. |
| `window_focus` | Focus a window. |
| `window_action` | Minimize, maximize, restore, close, move, or resize a window. |
| `clipboard_read` | Read text from the clipboard. |
| `clipboard_write` | Write text to the clipboard. |
| `hotkey` | Press a keyboard shortcut. |
| `key_press` | Press a single key. |
| `type_text` | Paste text quickly into the active window. |
| `mouse_position` | Return cursor coordinates. |
| `mouse_move` | Move the cursor. |
| `mouse_click` | Click a screen or window-relative coordinate. |
| `window_click` | Click inside a target window. |
| `mouse_drag` | Drag between coordinates. |
| `mouse_scroll` | Scroll. |

## UI Automation

| Tool | Purpose |
|------|---------|
| `ui_tree` | Inspect UI Automation elements for a window. |
| `ui_find` | Find elements by name, text, AutomationId, control type, class name, or value. |
| `ui_click` | Invoke or click a UI element. |
| `ui_type` | Type or set text in a UI element. |
| `ui_read_text` | Read element text or value. |
| `ui_wait` | Wait for an element to appear. |

## Browser

| Tool | Purpose |
|------|---------|
| `browser_list_installed` | List detected Chromium-family browsers. |
| `browser_open` | Open a controlled browser context. |
| `browser_new_tab` | Open a new controlled tab. |
| `browser_list_pages` | List controlled tabs. |
| `browser_navigate` | Navigate a page. |
| `browser_read_text` | Read visible DOM text. |
| `browser_click` | Click DOM elements. |
| `browser_type` | Fill or type into DOM inputs. |
| `browser_wait` | Wait for load, URL, or selector. |
| `browser_screenshot` | Capture a page screenshot. |
| `browser_eval` | Run page JavaScript. |
| `browser_downloads` | List recent downloads. |
| `browser_close` | Close a tab or browser context. |
