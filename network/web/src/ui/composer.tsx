import { useEffect, useRef, useState } from "preact/hooks";
import type { Post } from "../../../src/protocol/api.ts";
import { loadDraft, post, readyToWrite, saveDraft, state, upload } from "../app.ts";
import type { Picture } from "../lib/write.ts";
import { Avatar, Icon } from "./bits.tsx";

const MAX_CHARACTERS = 280;
const MAX_PICTURES = 10;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** A post's length as the network counts it: by what reads as one character. */
const count = (text: string) => [...graphemes.segment(text.trim())].length;
/** The @name being typed just before the cursor, if any. */
const mentionBefore = (text: string, cursor: number) => /(?:^|\s)@([A-Za-z0-9.-]*)$/.exec(text.slice(0, cursor))?.[1] ?? null;

/**
 * Where a post or a reply is written. The feed's sits at the top of the column, and a reply's in a
 * glass card under the post it answers. The draft is kept on this computer as it's typed. Pictures
 * come from the button, the clipboard, or a drop, and upload as they're added. ⌘ Return sends.
 */
export function Composer({ parent, card }: { parent?: Post; card?: boolean }) {
  const key = parent?.hash ?? "home";
  const [text, setText] = useState("");
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [uploading, setUploading] = useState(0);
  const [problem, setProblem] = useState("");
  const [cursor, setCursor] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  // Each post's reply keeps its own draft.
  useEffect(() => {
    let current = true;
    setPictures([]);
    setProblem("");
    void loadDraft(key).then((kept) => current && setText(kept));
    return () => void (current = false);
  }, [key]);
  // The field grows with what's typed, up to a third of the window.
  useEffect(() => {
    const area = field.current;
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${Math.min(area.scrollHeight, Math.round(innerHeight / 3))}px`;
  }, [text]);

  const typed = (value: string, at: number) => {
    setText(value);
    setCursor(at);
    saveDraft(key, value);
  };
  const length = count(text);
  // As many as the network takes: none on one deployed without a place to keep them.
  const limit = Math.min(state.network?.maxPictures ?? MAX_PICTURES, MAX_PICTURES);
  // Open also while there's something to say about a picture that didn't upload.
  const open = text !== "" || pictures.length > 0 || uploading > 0 || problem !== "";
  const ready = (length > 0 || pictures.length > 0) && length <= MAX_CHARACTERS && uploading === 0;
  const prefix = mentionBefore(text, cursor);
  const suggestions = prefix === null ? [] : state.members.filter((member) => member.fid !== state.fid && member.username.toLowerCase().startsWith(prefix.toLowerCase())).slice(0, 5);

  const pick = (username: string) => {
    const before = text.slice(0, cursor).replace(/@[A-Za-z0-9.-]*$/, `@${username} `);
    typed(before + text.slice(cursor), before.length);
    field.current?.focus();
  };
  const add = async (files: File[]) => {
    setProblem("");
    for (const file of files.filter((each) => each.type.startsWith("image/")).slice(0, Math.max(limit - pictures.length, 0))) {
      setUploading((n) => n + 1);
      try {
        const picture = await upload(file);
        setPictures((list) => (list.length < limit ? [...list, picture] : list));
      } catch (error) {
        setProblem(error instanceof Error ? error.message : "That picture didn't upload.");
      }
      setUploading((n) => n - 1);
    }
  };
  const send = async () => {
    if (!ready) return;
    // Cleared only once it's signed and kept, so nothing typed is lost to an error.
    const [sent, withPictures] = [text, pictures];
    if (!(await post(sent, withPictures, parent))) return;
    setText((now) => (now === sent ? "" : now));
    saveDraft(key, "");
    setPictures((now) => (now === withPictures ? [] : now));
  };
  const keyed = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) return (event.preventDefault(), void send());
    if ((event.key === "Tab" || event.key === "Enter") && suggestions.length) return (event.preventDefault(), pick(suggestions[0]!.username));
  };

  return (
    <form class={`composer${card ? " card-form" : ""}${open ? " open" : ""}`} onSubmit={(event) => (event.preventDefault(), void send())}
      onDragOver={(event) => event.preventDefault()} onDrop={(event) => (event.preventDefault(), void add([...(event.dataTransfer?.files ?? [])]))}>
      {card ? null : <Avatar fid={state.fid} />}
      <label class="hidden" for={`write-${key}`}>{parent ? "Reply" : "Post"}</label>
      <textarea id={`write-${key}`} ref={field} class="write" rows={1} placeholder={parent ? "Post your reply" : "Write a post…"} value={text}
        onInput={(event) => typed(event.currentTarget.value, event.currentTarget.selectionStart ?? event.currentTarget.value.length)}
        onKeyUp={(event) => setCursor(event.currentTarget.selectionStart ?? 0)} onClick={(event) => setCursor(event.currentTarget.selectionStart ?? 0)}
        onKeyDown={keyed} onFocus={readyToWrite} onPaste={(event) => { const files = [...(event.clipboardData?.files ?? [])]; if (files.length) { event.preventDefault(); void add(files); } }} />
      {suggestions.length ? (
        <div class="suggest" role="listbox" aria-label="People">
          {suggestions.map((member, index) => (
            <button type="button" role="option" aria-selected={index === 0} onClick={() => pick(member.username)}>
              <Avatar fid={member.fid} username={member.username} src={member.avatar} size={24} /><span class="name grow clip">{member.username}</span><span class="meta clip">{member.displayName}</span>
            </button>
          ))}
        </div>
      ) : null}
      {pictures.length || uploading ? (
        <div class="thumbs">
          {pictures.map((picture) => (
            <span class="thumb">
              <img src={picture.preview} alt="" />
              <button type="button" class="tap" aria-label="Remove picture" onClick={() => setPictures((list) => list.filter((each) => each !== picture))}><span class="dot"><Icon name="x" size={12} bold /></span></button>
            </span>
          ))}
          {uploading ? <span class="thumb meta" role="status">Uploading…</span> : null}
        </div>
      ) : null}
      <div class="tools">
        <input ref={picker} class="hidden" type="file" accept="image/jpeg,image/png,image/gif" multiple tabIndex={-1} aria-hidden="true"
          onChange={(event) => { void add([...(event.currentTarget.files ?? [])]); event.currentTarget.value = ""; }} />
        {limit > 0 ? <button type="button" class="tap start" aria-label="Add pictures" disabled={pictures.length >= limit} onClick={() => picker.current?.click()}><Icon name="photo" size={20} /></button> : null}
        {open ? <span class={`meta grow${problem ? " danger" : ""}`} role={problem ? "alert" : undefined}>{problem || (card ? "" : limit > 0 ? "Paste or drop pictures. ⌘ Return posts." : "⌘ Return posts.")}</span> : null}
        {open ? <span class={`meta${length > MAX_CHARACTERS ? " danger" : ""}`}>{length} / {MAX_CHARACTERS}</span> : null}
        <button class="btn small" disabled={!ready}>{parent ? "Reply" : "Post"}</button>
      </div>
    </form>
  );
}
