import { DEFAULT_MAX_LINES, DEFAULT_MAX_BYTES } from "@earendil-works/pi-coding-agent";

const freeze = value => { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; };
export const hostToolDefinitions = freeze([
  {
    "name": "host_list",
    "title": "List host files",
    "description": "List files on the user's host system. Controlled by the app's shield access level.",
    "parameters": {
      "type": "object",
      "required": [
        "path"
      ],
      "properties": {
        "path": {
          "type": "string",
          "description": "Absolute path, ~/path, or a path relative to the user's home directory"
        }
      },
      "additionalProperties": false
    }
  },
  {
    "name": "host_read",
    "title": "Read host file",
    "description": `Read a text file on the user's host system. Controlled by the app's shield access level. With offset or limit, Pi returns up to ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024} KiB of file content, plus continuation advice. If maxBytes cannot fit the result, increase it or request fewer lines.`,
    "parameters": {
      "type": "object",
      "required": [
        "path"
      ],
      "properties": {
        "path": {
          "type": "string",
          "description": "Absolute path, ~/path, or a path relative to the user's home directory"
        },
        "offset": {
          "type": "integer", "minimum": 1, "maximum": 9007199254740991,
          "description": "First line to read (1-based). An offset beyond the file is an error."
        },
        "limit": {
          "type": "integer", "minimum": 1, "maximum": 9007199254740991,
          "description": "Maximum number of lines to return, starting at offset or line 1. maxBytes still applies."
        },
        "maxBytes": {
          "type": "integer",
          "minimum": 1,
          "maximum": 4194304,
          "default": 1048576
        }
      },
      "additionalProperties": false
    }
  },
  {
    "name": "host_write",
    "title": "Write host file",
    "description": "Use for explicit requests to save or change real files in the user's folders. Creates missing subfolders. For edits read the file with host_read first, then supply the full updated content and overwrite=true. Only report a saved file after success. Respect the current shield and excluded locations.",
    "parameters": {
      "type": "object",
      "required": [
        "path",
        "content"
      ],
      "properties": {
        "path": {
          "type": "string",
          "description": "Absolute path, ~/path, or a path relative to the user's home directory"
        },
        "content": {
          "type": "string",
          "maxLength": 10485760
        },
        "overwrite": {
          "type": "boolean",
          "default": false,
          "description": "Must be true to replace an existing file"
        }
      },
      "additionalProperties": false
    }
  },
  {
    "name": "host_run",
    "title": "Run host command",
    "description": "Run a shell command as the logged-in user. Controlled by the app's shield access level.",
    "parameters": {
      "type": "object",
      "required": [
        "command"
      ],
      "properties": {
        "command": {
          "type": "string",
          "minLength": 1,
          "maxLength": 16384
        },
        "cwd": {
          "type": "string",
          "description": "Working directory; defaults to the user's home directory"
        },
        "timeoutSeconds": {
          "type": "integer",
          "minimum": 1,
          "maximum": 120,
          "default": 30
        }
      },
      "additionalProperties": false
    }
  }
]);
