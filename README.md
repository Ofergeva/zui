# zui — a front-end framework for ZZ (v0.2)

zui follows the Elm architecture. ZZ has no lambdas, so an event handler isn't a
callback. Each event instead carries a **message**: a variant of your own `Msg`
enum. ZZ checks your `update` for exhaustiveness, so every message must be
handled or the app doesn't compile.

```
init()             -> Model     initial state
update(model, msg) -> Model     state transition, one message at a time
view(model)        -> J         virtual DOM; zui patches the real DOM
```

## A complete app

```zz
<- { mount, div, p, input, button, text, cls, value, onClick, onInput } = "../../zui/zui"

E Msg
  Inc
  Dec
  Rename(s)          // a message that carries data
;

S Model
  i#count
  s#name
;

Model Z init() Model(0, "counter") ;

Model Z update(Model#m Msg#msg)
  ??(msg)
    | Msg.Inc => m.with(count = m.count + 1)
    | Msg.Dec => m.with(count = m.count - 1)
    | Msg.Rename(name) => m.with(name = name)
  ;
;

J Z view(Model#m)
  div([cls("counter")], [
    input([value(m.name), onInput(Msg.Rename)]),   // Msg.Rename(<input value>)
    p([], [text(s"{m.name}: {m.count}")]),
    button([onClick(Msg.Dec)], [text("-")]),
    button([onClick(Msg.Inc)], [text("+")])
  ])
;

mount("#app", init, update, view)
```

Everything is type-checked, `mount` included. It is generic over the model and
message types, so passing an `update` or `view` with the wrong shape is a compile
error. So is `onInput(Msg.Inc)`: `onInput` needs a `Msg Z(s)`.

## Run it

```bash
npm run dev:counter        # http://localhost:5173/examples/counter/
npm run dev:todos          # http://localhost:5173/examples/todos/
npm test                   # headless-Chrome end-to-end tests (no deps)

node bin/zui.mjs dev  <app-dir> [--port 5173]   # build + serve + live reload
node bin/zui.mjs build <app-dir>                # -> <app-dir>/compiled/
```

An app directory holds `app.zz` and an `index.html` that loads
`./compiled/app.js` as a module. The build uses the compiler's browser target,
so `compiled/` is self-contained: the app, zui (`compiled/_lib/...`) and any
`std` modules it uses (`compiled/__std/`). In dev mode, compile errors show in
the terminal and as an overlay in the browser.

The CLI looks for the ZZ compiler in this order: `$ZZ_COMPILER`, then `zz` on
PATH, then `../../zz/dist/index.js`.

## API

**Elements**: `el(tag, attrs, kids)` plus `div span p h1 h2 h3 button label form
ul ol li a section header footer nav strong em small pre code textarea select
option`, each as `tag(J[]#attrs J[]#kids)`. Void elements: `input(attrs)`,
`img(attrs)`, `br()`, `hr()`. Text: `text(s)`. Empty placeholder: `none()`.
Single-letter tags (`b`, `i`, `s`) collide with ZZ type names, so use
`el("b", ...)` for those.

**Attributes**: `attr(name, value)`, `cls`, `clsIf(name, bool)`, `id`, `href`,
`src`, `placeholder`, `inputType`, `style`.

**Properties** (re-synced against the live DOM on every render, for form
state): `value(s)`, `checked(b)`, `disabled(b)`.

**Events**

| Helper | Dispatches |
|---|---|
| `onClick(msg)`, `onSubmit(msg)` (calls `preventDefault`), `on("dblclick", msg)` | `msg` (may carry data: `onClick(Msg.Remove(idx))`) |
| `onInput(Msg.SetDraft)`, `onChange(...)` | `Msg.SetDraft(target.value)` |
| `onCheck(Msg.SetDone)` | `Msg.SetDone(target.checked)` |
| `onKeyDown(Msg.Key)` | `Msg.Key(event.key)` |
| `onWith(event, "value" / "checked" / "key", toMsg)` | generic form of the three above |

`toMsg` is any function of the right type: an enum constructor like
`Msg.SetDraft`, or your own `Msg Z(s)` function.

## How it works

- `view` returns a tree of `J` objects (`{t, a, k}`). zui diffs the tree
  against the previous one by child index and patches the DOM in place, so
  inputs keep focus and cursor position.
- Each element gets one real listener per event type, which reads the current
  message from the element. A re-render only swaps that message and never
  re-binds listeners.
- Messages are queued: `update` and the render for one message finish before
  the next message starts.
- `init`, `update` and `view` compile to plain synchronous JS functions unless
  they call something that waits; zui awaits them either way.
- Everything is ZZ except the DOM runtime: two `$js` blocks in `zui/zui.zz`,
  the diff/patch code and the body of `mount`.

## Known limits

- **No keyed diffing.** Lists are matched by index. Removing an item from the
  middle re-patches every item after it. Correct, but wasteful.
- **No effects or subscriptions.** You can call `std/http` inside `update`
  because ZZ calls block, but the UI can't show a loading state while it waits,
  and there are no timers or `every(1s)` subscriptions.
- **No components with local state.** Compose views with plain functions, as
  `item()` does in the todos example.
- `view` returns an untyped `J`, so any `J` passes as a node. A typed
  `Html<Msg>` is now expressible in ZZ (generic structs as array elements,
  `Html<M>[]`), but it is not done yet.
