/** The tool that asks the person questions in the reply (server/ask-user.ts), and its part in a message. */
export const ASK_USER = "ask_user";
export const ASK_USER_PART = `tool-${ASK_USER}` as const;
