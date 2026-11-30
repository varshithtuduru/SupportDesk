import { env } from "cloudflare:workers";
import { getChatGPTUser } from "../app/chatgpt-auth";
import { createHandler } from "./server-core";

export const handleApi = createHandler({ env, getChatGPTUser });
