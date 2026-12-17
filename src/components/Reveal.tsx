import { useRef, type ReactNode } from "react";
import { useRetainedContent } from "../hooks/useRetainedContent";
import "./reveal.css";

interface RevealProps {
  open: boolean;
  direction?: "left" | "right" | "down";
  className?: string;
  keepMounted?: boolean;
  children: ReactNode | (() => ReactNode);
}

/** The shell stays in the layout so CSS can reverse a transition mid-flight.
 * Disable interaction immediately, but only release the contents after closing. */
export default function Reveal({ open, direction = "down", className = "", keepMounted, children }: RevealProps) {
  const shell = useRef<HTMLDivElement>(null);
  const visible = useRetainedContent(open || null, shell) !== null;
  return (
    <div ref={shell} className={"reveal reveal-" + direction + " " + className}
      data-open={open} data-closed={!visible} inert={!open} aria-hidden={!open}>
      {(visible || keepMounted) && (typeof children === "function" ? children() : children)}
    </div>
  );
}
