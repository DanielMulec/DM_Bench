/** A subagent, with code in its answer. */
export const subagent = "subagent";

/** A Turn the user stopped while its answer streamed. */
export const stoppedTurn = "stopped-turn";

/** The message sent after `stoppedTurn`. */
export const continuedTurn = "continued-turn";

/** A permission Claude Code asked for, allowed. */
export const permissionAllowed = "permission-allowed";

/** Two subagents whose permissions waited at once. */
export const subagentRequests = "subagent-requests";

/** A message sent into a running Turn, taken at Claude Code's next step. */
export const messageIntoTurn = "message-into-turn";

export const fullAccessWrite = "full-access-write";

/**
 * A scratch folder with a command of its own: Claude Code's start-up answer with its own commands and
 * the folder's, and that command sent with a name.
 */
export const slashCommands = "slash-commands";

/** The folder's own command in `slashCommands`. */
export const foldersOwnCommand = "scratch-greeting";

/**
 * Two commands in the background that the user stops while no Turn runs: the first Turn starts them,
 * and it and the second each ask to write a file under "Ask for approval".
 */
export const backgroundTaskStopped = "background-task-stopped";

/** A list of twelve todos, which the opened dock scrolls. */
export const todoListLong = "todo-list-long";

/** The real Claude Code shown an image of a red circle, with a question. */
export const imageDescribed = "image-described";

export const imageIntoTurn = "image-into-turn";
