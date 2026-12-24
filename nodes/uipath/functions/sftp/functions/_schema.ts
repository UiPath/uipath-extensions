import type { JsonSchema } from "@uipath/coded-functions-js-sdk";

const schema = <const S extends JsonSchema>(value: S): S => value;

export const PROTOCOLS = ["sftp", "ftp", "ftps"] as const;
export const ACTIONS = ["list", "upload", "delete", "rename", "mkdir", "exists"] as const;
export const ENTRY_TYPES = ["file", "directory", "symlink", "other"] as const;

const orchestratorAsset = {
  "x-uipath-resource-kind": "Asset",
  // Canvas needs the asset fields at the top level to bind name and folderPath.
  anyOf: [{ type: "object", required: ["name"] }, { type: "null" }],
  properties: {
    name: { type: "string", description: "Asset name." },
    folderPath: { type: "string", description: "Folder of the asset." },
  },
  additionalProperties: false,
} as const;

export const sftpInput = schema({
  type: "object",
  definitions: {
    "orchestrator-asset": orchestratorAsset,
  },
  properties: {
    protocol: {
      type: "string",
      enum: [...PROTOCOLS],
      description:
        "sftp uses SSH. ftps is FTP over TLS (explicit TLS, or implicit TLS when the port is 990). If the server requires TLS session reuse and the certificate is verified or pinned, list can retry with STAT over the TLS control connection. Transfers still require a compatible data connection. ftp is plain FTP and sends the login and the files unencrypted.",
    },
    host: {
      type: "string",
      minLength: 1,
      description: "Host name or IP address of the server.",
    },
    port: {
      type: "integer",
      minimum: 1,
      maximum: 65535,
      description: "Port of the server. Defaults to 22 for sftp and 21 for ftp and ftps.",
    },
    credential: {
      $ref: "#/definitions/orchestrator-asset",
      description:
        "Orchestrator Credential asset that holds the user name and the password. With privateKey set, the password is used as the key passphrase.",
    },
    privateKey: {
      $ref: "#/definitions/orchestrator-asset",
      description:
        "Orchestrator Secret asset that holds a PEM or OpenSSH private key. SFTP only. Set it to sign in with a key instead of the password.",
    },
    hostKeySha256: {
      type: "string",
      description:
        "SHA-256 fingerprint of the server host key, as hex or as the base64 form that ssh-keygen prints (with or without the SHA256: prefix). SFTP only. Required for sftp unless insecureSkipHostKeyCheck is true. Cannot be combined with insecureSkipHostKeyCheck. The pair is refused because the pin would be ignored.",
    },
    tlsCertSha256: {
      type: "string",
      description:
        "SHA-256 fingerprint of the FTPS server certificate, as hex or as the base64 form that openssl prints (with or without the SHA256: prefix). FTPS only. Set it to trust a self-signed or private-CA certificate. The server must present exactly this certificate before the login is sent. Cannot be combined with insecureSkipHostKeyCheck. The check runs on the control connection before the login is sent. Data connections are checked against the pin too, except one that reuses the TLS session of a connection already checked. Without the pin, the certificate must be valid for the host name.",
    },
    insecureSkipHostKeyCheck: {
      type: "boolean",
      default: false,
      description:
        "Skip the host key check for sftp and the certificate check for ftps. Anyone on the network path can then impersonate the server and read the login. Cannot be combined with hostKeySha256 or tlsCertSha256.",
    },
    action: {
      type: "string",
      enum: [...ACTIONS],
      description:
        "list shows a folder. upload writes text to a file. delete removes a file. rename moves a file or folder to newPath. mkdir creates a folder and any missing parent folders, and succeeds when the folder already exists. exists tells whether a file or folder is there.",
    },
    path: {
      type: "string",
      minLength: 1,
      description:
        "Remote path to act on. For upload, the path of the file to write.",
    },
    newPath: {
      type: "string",
      description: "New remote path. Required for rename.",
    },
    text: {
      type: "string",
      description: "Text to upload as UTF-8. Required for upload.",
    },
    overwrite: {
      type: "boolean",
      default: true,
      description:
        "For upload. true replaces a file that is already there. false fails with SFTP_TARGET_EXISTS instead, and works with sftp only. The bytes go to a temporary name next to the target and are then renamed, so the target never contains a partial upload. If cleanup fails or the transfer times out, the action tries to remove the temporary file over a second connection. When the server cannot replace a file by rename, the old file is moved aside first and put back if the swap fails.",
    },
    filter: {
      type: "string",
      description:
        "For list. A pattern for the entry names. * matches any run of characters and ? matches one character. Matching ignores case. Leave it empty to list everything.",
    },
    timeoutSeconds: {
      type: "integer",
      minimum: 1,
      maximum: 3600,
      default: 300,
      description:
        "How long the whole action may take, from connect to close, in seconds. The action fails with SFTP_TIMEOUT after that.",
    },
  },
  required: ["protocol", "host", "credential", "action", "path"],
  additionalProperties: false,
});

export const sftpOutput = schema({
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: [...ACTIONS],
      description: "The action that ran.",
    },
    path: { type: "string", description: "The remote path the action ran on." },
    newPath: {
      type: "string",
      description: "The new remote path. Set for rename.",
    },
    entries: {
      type: "array",
      description: "Folder entries. Set for list.",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "Entry name." },
          path: { type: "string", description: "Full remote path of the entry." },
          type: {
            type: "string",
            enum: [...ENTRY_TYPES],
            description: "Kind of entry.",
          },
          size: { type: "integer", description: "Size in bytes." },
          modifiedAt: {
            type: "string",
            description: "Last change time as an ISO 8601 string. Empty when the server does not say.",
          },
        },
        required: ["name", "path", "type", "size", "modifiedAt"],
        additionalProperties: false,
      },
    },
    size: {
      type: "integer",
      description: "Bytes written. Set for upload.",
    },
    exists: {
      type: "boolean",
      description: "Whether the path exists. Set for exists.",
    },
    type: {
      type: "string",
      enum: [...ENTRY_TYPES],
      description: "Kind of entry at the path. Set for exists when the path exists.",
    },
  },
  required: ["action", "path"],
  additionalProperties: false,
});
