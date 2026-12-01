import type { ComponentChildren } from "preact";
import type { Post } from "../../../src/protocol/api.ts";
import { useState } from "preact/hooks";
import { FEEDBACK_FID, nameOf, navigate, postHref, remove, state, tabHref, toggleLike, view, waiting } from "../app.ts";
import { hasCard, shownText } from "../lib/feed.ts";
import { ago, goneIn, stamp } from "../lib/time.ts";
import { Avatar, Icon, Link, PostText } from "./bits.tsx";

/** The tallest one picture's shape gets, width over height, as `FatlineStyle.singlePictureTallest`. Past it, it's cropped. */
const SINGLE_TALLEST = 1 / 2

/**
 * One picture shows whole at its own shape, as on X: the column's width, or narrower so it's no taller
 * than `--single-picture`. More sit in a row 256 high that scrolls sideways, each 3:4 to 1:1.
 * `still` ones, in an Activity row that opens its post as a whole, don't open on their own.
 */
export function Pictures({ post, still }: { post: Post; still?: boolean }) {
  const pictures = post.embeds.flatMap((embed) => (embed.type === "image" ? [{ src: embed.src, full: embed.full, width: embed.width, height: embed.height }] : []));
  if (!pictures.length) return null;
  const open = (index: number) => view(pictures.map((picture) => ({ src: picture.full, width: picture.width, height: picture.height })), index, { name: nameOf(post.fid), text: shownText(post, location.host) });
  const picture = (index: number, style: Record<string, string>) => {
    const { src, width, height } = pictures[index]!;
    const image = <img src={src} alt="" width={width} height={height} loading="lazy" decoding="async" />;
    if (still) return <span class="pic" style={style}>{image}</span>;
    return (
      <button class="pic" style={style} aria-label={`Picture ${index + 1} of ${pictures.length}`} onClick={() => open(index)}>
        {image}
      </button>
    );
  };
  const shape = (index: number) => pictures[index]!.width / Math.max(pictures[index]!.height, 1);
  if (pictures.length === 1) return picture(0, { "--shape": `${Math.max(SINGLE_TALLEST, shape(0))}` });
  return <div class="pics">{pictures.map((_, index) => picture(index, { "--shape": `${Math.max(0.75, Math.min(1, shape(index)))}` }))}</div>;
}

/**
 * A link's card, as the author's app made it, and a quoted post. A link with no card is only the link in
 * the text. The card has the page's picture, when the app sent one, beside its words, as the iPhone's
 * (`NetworkLinkCard`).
 */
function Cards({ post }: { post: Post }) {
  return (
    <>
      {post.embeds.map((embed) => {
        if (embed.type === "image") return null;
        const quoted = embed.post;
        if (quoted) {
          return (
            <Link class="card" href={postHref(quoted.hash)}>
              <span class="line1"><Avatar fid={quoted.fid} size={24} /><span class="name grow">{nameOf(quoted.fid)}</span><span class="meta">{ago(quoted.time, state.now)}</span></span>
              <span class="lines">{quoted.text}</span>
            </Link>
          );
        }
        if (embed.type === "post" || quoted === null) return <span class="card meta">This post was deleted</span>;
        if (!hasCard(embed) || !embed.preview) return null;
        return (
          <a class="card link" href={embed.url} target="_blank" rel="noopener noreferrer">
            {embed.preview.image ? <span class="card-pic"><img src={embed.preview.image} alt="" loading="lazy" decoding="async" /></span> : null}
            <span class="words">
              <span class="name clip">{embed.preview.title}</span>
              {embed.preview.description ? <span class="meta lines">{embed.preview.description}</span> : null}
              <span class="meta clip">{hostOf(embed.url)}</span>
            </span>
          </a>
        );
      })}
    </>
  );
}

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * Reply and like, each in a slot of its own width, so the heart stays put with a count or without.
 * Reply opens the post beside the feed, where its reply is written. Your own opened post can be deleted.
 */
function Actions({ post, size = 18, opened }: { post: Post; size?: number; opened?: boolean }) {
  const [asking, setAsking] = useState(false);
  const mine = opened && post.fid === state.fid;
  return (
    <div class="acts">
      <Link class="act" href={postHref(post.hash)} label={`Reply, ${post.replies} replies`}><Icon name="bubble" size={size} />{post.replies || ""}</Link>
      <button class={`act${post.liked ? " lit" : ""}`} aria-label={`${post.liked ? "Unlike" : "Like"}, ${post.likes} likes`} aria-pressed={post.liked} onClick={() => void toggleLike(post)}>
        <Icon name="heart" size={size} filled={post.liked} />{post.likes || ""}
      </button>
      {mine && !asking ? <button class="meta strong end-act" onClick={() => setAsking(true)}>Delete</button> : null}
      {mine && asking ? (
        <span class="end-act confirm">
          <button class="meta strong" onClick={() => setAsking(false)}>Cancel</button>
          <button class="meta strong danger" onClick={() => (void remove(post), navigate(tabHref()))}>Delete Post</button>
        </span>
      ) : null}
    </div>
  );
}

/** Where a post's author leads: their card, or nowhere for feedback, which is no member. */
/** Someone's picture or name, which opens them in Members. feedback isn't a member, so it opens nothing. */
export function Who({ fid, class: cls, label, style, children }: { fid: number; class: string; label?: string; style?: Record<string, string | number>; children: ComponentChildren }) {
  return fid === FEEDBACK_FID ? <span class={cls} style={style}>{children}</span> : <Link class={cls} href={`/members/${fid}`} label={label} style={style}>{children}</Link>;
}

/** A post in a list: the feed, a conversation, or Activity. */
export function PostRow(props: { post: Post; above?: boolean; below?: boolean; replyingTo?: number | null; picked?: boolean }) {
  const { post } = props;
  const cls = `post${props.above ? " above" : ""}${props.below ? " below" : ""}${props.picked ? " picked" : ""}`;
  if (post.deleted) {
    return (
      <article class={`${cls} plain`}>
        <span class="av" aria-hidden="true" />
        <div class="body"><span class="secondary">This post was deleted</span></div>
      </article>
    );
  }
  return (
    <article class={cls}>
      <Who fid={post.fid} class="face" label={nameOf(post.fid)}><Avatar fid={post.fid} /></Who>
      <div class="body">
        <div class="line1"><Who fid={post.fid} class="name grow clip">{nameOf(post.fid)}</Who><span class="meta">{ago(post.time, state.now)}</span></div>
        {props.replyingTo ? <span class="meta">Replying to <b>{nameOf(props.replyingTo)}</b></span> : null}
        {post.storyReply ? <span class="meta">Replied to <b>{nameOf(post.storyReply.fid)}</b>’s story{goneIn(post.ends, state.now) ? ` · ${goneIn(post.ends, state.now)}` : ""}</span> : null}
        <Link href={postHref(post.hash)}><PostText post={post} /></Link>
        <Pictures post={post} />
        <Cards post={post} />
        {waiting(post.hash) && state.offline ? <span class="meta">Sends when you're back online.</span> : <Actions post={post} />}
      </div>
    </article>
  );
}

/**
 * The post a pane was opened for, with its text from the gutter and its time spelled out. `above`: it's
 * a reply, under what it answers, so the line comes down into its picture.
 */
export function OpenedPost({ post, above }: { post: Post; above?: boolean }) {
  const cls = `opened${above ? " above" : ""}`;
  if (post.deleted) return <article class={cls}><span class="secondary">This post was deleted</span><span /></article>;
  return (
    <article class={cls}>
      <Who fid={post.fid} class="who">
        <Avatar fid={post.fid} />
        <span class="name">{nameOf(post.fid)}</span>
      </Who>
      <PostText post={post} />
      <Pictures post={post} />
      <Cards post={post} />
      <span class="meta">{stamp(post.time)}</span>
      <Actions post={post} size={20} opened />
    </article>
  );
}
