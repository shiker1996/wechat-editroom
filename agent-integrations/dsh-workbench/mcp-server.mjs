#!/usr/bin/env node
import { createJianziClient } from './shared/client.mjs';
import { executeJianziTool, JIANZI_TOOLS } from './shared/tools.mjs';
import { startJianziMcpServer } from './shared/mcp-server-core.mjs';
import { parseMcpGroupArg, selectJianziToolsForGroup } from './shared/mcp-tool-groups.mjs';

const group = parseMcpGroupArg();
const tools = selectJianziToolsForGroup(JIANZI_TOOLS, group);
const serverName = group ? `jianzi-workbench-${group}` : 'jianzi-workbench';
const client = createJianziClient();
startJianziMcpServer({
  executeTool: (name, args) => executeJianziTool(client, name, args, { projectRoot: process.env.JIANZI_PROJECT_ROOT }),
  tools,
  serverName,
});
