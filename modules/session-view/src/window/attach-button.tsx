import { text } from "@dm-bench/core/texts";
import { ImageType } from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { PlusIcon } from "@dm-bench/ui/icons";
import { useRef } from "react";

/**
 * `+` at the left of the message box's controls, as Variant A draws it: it opens the system's
 * file picker for images, several at once, and hands over the files picked.
 */
export const AttachButton = ({
  onPick,
}: {
  readonly onPick: (files: ReadonlyArray<File>) => void;
}) => {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={text("session.attach")}
        title={text("session.attach")}
        className="text-muted-foreground"
        onClick={() => picker.current?.click()}
      >
        <PlusIcon aria-hidden />
      </Button>
      <input
        ref={picker}
        type="file"
        accept={ImageType.literals.join(",")}
        multiple
        hidden
        tabIndex={-1}
        aria-hidden
        onChange={(event) => {
          onPick([...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />
    </>
  );
};
