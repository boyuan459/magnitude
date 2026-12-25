import { useRef, useState } from "react"
import { Option } from "effect"
import type { PixelSize, WorkflowSetting } from "@magnitudedev/sdk"
import { Button } from "../ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../ui/dialog"
import { Input } from "../ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select"
import { Switch } from "../ui/switch"

export type SaveSetting = (setting: string, value: unknown) => Promise<unknown>

const SAVE_AFTER_MS = 600
/** More of these would push Generate out of the smallest window. */
const SHOWN_SETTINGS = 6

const usualSizes: ReadonlyArray<PixelSize> = [
  { width: 1024, height: 1024 }, { width: 1216, height: 832 }, { width: 832, height: 1216 }, { width: 1344, height: 768 }, { width: 768, height: 1344 }, { width: 768, height: 768 }, { width: 512, height: 512 },
]
/** The usual sizes, and the current one if it's another. */
export const sizeChoices = (current: PixelSize): ReadonlyArray<PixelSize> =>
  usualSizes.some(({ width, height }) => width === current.width && height === current.height) ? usualSizes : [current, ...usualSizes]
const sizeLabel = ({ width, height }: PixelSize) => `${width}×${height}`

/** Text that saves itself shortly after typing stops, or on leaving the field. It shows what was typed until that is saved. */
const useTypedText = (saved: string, save: (text: string) => Promise<unknown> | undefined) => {
  const [typed, setTyped] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const commit = (text: string) => {
    clearTimeout(timer.current)
    const settle = () => setTyped(current => current === text ? null : current)
    const saving = text === saved ? undefined : save(text)
    if (saving === undefined) settle()
    else void saving.then(settle, settle)
  }
  return {
    value: typed ?? saved,
    change: (text: string) => { setTyped(text); clearTimeout(timer.current); timer.current = setTimeout(() => commit(text), SAVE_AFTER_MS) },
    leave: () => { if (typed !== null) commit(typed) },
  }
}

export function PromptField({ setting, placeholder, onSave }: { setting: Extract<WorkflowSetting, { _tag: "Text" }>; placeholder?: string; onSave: SaveSetting }) {
  const text = useTypedText(setting.value, value => onSave(setting.id, value))
  return <textarea aria-label={setting.label} placeholder={placeholder ?? "Describe the image…"} value={text.value} onChange={event => text.change(event.target.value)} onBlur={text.leave}
    className="max-h-44 min-h-10 flex-1 basis-0 resize-none rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[13px] leading-5 text-slate-900 outline-none placeholder:text-slate-500 focus-visible:border-blue-500 focus-visible:ring-2 focus-visible:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100" />
}

function NumberField({ label, value, placeholder, onSave }: { label: string; value: number | null; placeholder?: string; onSave: (value: number | null) => Promise<unknown> }) {
  const text = useTypedText(value === null ? "" : String(value), typed => {
    const number = typed.trim() === "" ? null : Number(typed)
    if (number === null ? placeholder === undefined : !Number.isFinite(number)) return undefined
    return onSave(number)
  })
  return <Input aria-label={label} inputMode="decimal" placeholder={placeholder} value={text.value} onChange={event => text.change(event.target.value)} onBlur={text.leave} />
}

function Choice<T>({ label, value, options, textOf, onChange }: { label: string; value: string; options: ReadonlyArray<T>; textOf: (option: T) => string; onChange: (option: T) => void }) {
  return <Select value={value} onValueChange={next => Option.map(Option.fromNullable(options.find(option => textOf(option) === next)), onChange)}>
    <SelectTrigger aria-label={label} className="w-full min-w-0 gap-1 px-2 [@container_(max-width:24rem)]:px-1.5 [@container_(max-width:24rem)]:text-xs"><SelectValue /></SelectTrigger>
    <SelectContent>{options.map(option => <SelectItem key={textOf(option)} value={textOf(option)}>{textOf(option)}</SelectItem>)}</SelectContent>
  </Select>
}

/** Pictures have a field of their own, larger than these. */
export type SmallSetting = Exclude<WorkflowSetting, { _tag: "Image" }>

function SettingControl({ setting, onSave }: { setting: SmallSetting; onSave: SaveSetting }) {
  const save = (value: unknown) => { void onSave(setting.id, value).catch(() => {}) }
  switch (setting._tag) {
    case "Text": return <PromptField setting={setting} onSave={onSave} />
    case "Size": return <Choice label={setting.label} value={sizeLabel(setting.value)} options={sizeChoices(setting.value)} textOf={sizeLabel} onChange={save} />
    case "Choice": return <Choice label={setting.label} value={setting.value} options={setting.options} textOf={option => option} onChange={save} />
    case "Toggle": return <div className="flex h-8 items-center"><Switch aria-label={setting.label} checked={setting.value} onCheckedChange={save} /></div>
    case "Seed": return <NumberField label={setting.label} value={setting.value} placeholder="Random" onSave={value => onSave(setting.id, value)} />
    case "Number": {
      const count = (setting.max - setting.min) / setting.step + 1
      return Number.isInteger(count) && count <= 16
        ? <Choice label={setting.label} value={String(setting.value)} options={Array.from({ length: count }, (_, index) => setting.min + index * setting.step)} textOf={String} onChange={save} />
        : <NumberField label={setting.label} value={setting.value} onSave={value => onSave(setting.id, value)} />
    }
  }
}

const Labelled = ({ setting, onSave }: { setting: SmallSetting; onSave: SaveSetting }) => <div className="flex min-w-0 flex-col gap-1">
  <span className="truncate text-xs text-slate-500 dark:text-slate-400">{setting.label}</span>
  <SettingControl setting={setting} onSave={onSave} />
</div>

/** Every setting but the prompt. What doesn't fit opens in a window, so the page never scrolls. */
export function SettingFields({ settings, onSave }: { settings: ReadonlyArray<SmallSetting>; onSave: SaveSetting }) {
  const [open, setOpen] = useState(false)
  const shown = settings.slice(0, settings.length > SHOWN_SETTINGS ? SHOWN_SETTINGS - 1 : SHOWN_SETTINGS)
  return <div className="grid shrink-0 grid-cols-3 items-end gap-2">
    {shown.map(setting => <Labelled key={setting.id} setting={setting} onSave={onSave} />)}
    {shown.length < settings.length && <Button variant="outline" onClick={() => setOpen(true)}>All {settings.length} settings</Button>}
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-md">
        <DialogHeader><DialogTitle>Settings</DialogTitle></DialogHeader>
        {settings.map(setting => <Labelled key={setting.id} setting={setting} onSave={onSave} />)}
      </DialogContent>
    </Dialog>
  </div>
}
