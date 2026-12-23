import { defineFunction, type FunctionContext } from "@uipath/coded-functions-js-sdk";
import { run, type SftpInput, type SftpOutput } from "./_run.ts";
import { sftpInput, sftpOutput } from "./_schema.ts";

export default defineFunction({
  name: "sftp",
  description:
    "Lists, uploads (text), deletes and renames files, creates folders (mkdir) and checks whether a path exists (exists) on an SFTP, FTP or FTPS server.",
  input: sftpInput,
  output: sftpOutput,
  handler: (input: SftpInput, ctx: FunctionContext): Promise<SftpOutput> => run(input, ctx),
});
