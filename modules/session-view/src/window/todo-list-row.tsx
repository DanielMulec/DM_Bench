import { text } from "@dm-bench/core/texts";
import type { SessionItem, TodoList } from "@dm-bench/core/shapes";
import { ListTodoIcon } from "@dm-bench/ui/icons";
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@dm-bench/ui/trace";

import { itemData } from "./item-data.ts";
import { TodoLines } from "./todo-lines.tsx";

/** An update of the todo list in a Turn's work, which opens to the list as it stood then. */
export const TodoListRow = ({
  item,
  list,
}: {
  readonly item: SessionItem;
  readonly list: TodoList;
}) => (
  <TraceCollapsible {...itemData(item)}>
    <TraceCollapsibleTrigger>
      <TraceLine>
        <TraceIcon>
          <ListTodoIcon />
        </TraceIcon>
        <TraceTitle>{text("session.todoList.updated")}</TraceTitle>
      </TraceLine>
    </TraceCollapsibleTrigger>
    <TraceCollapsibleContent>
      <TodoLines todos={list.todos} active={false} />
    </TraceCollapsibleContent>
  </TraceCollapsible>
);
