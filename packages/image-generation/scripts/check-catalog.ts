/** Compares every offered model file with Hugging Face: length, checksum, license and free access. */
import { Schema } from "effect"
import { catalog } from "../src/catalog"

const Files = Schema.Array(Schema.Struct({ path: Schema.String, size: Schema.Number, lfs: Schema.optional(Schema.Struct({ oid: Schema.String })) }))
const Repository = Schema.Struct({
  gated: Schema.Union(Schema.Boolean, Schema.String),
  private: Schema.Boolean,
  cardData: Schema.optional(Schema.Struct({ license: Schema.optional(Schema.Union(Schema.String, Schema.Array(Schema.String))) })),
})
const licenses = { "Apache 2.0": "apache-2.0", MIT: "mit", "BSD 2-Clause": "bsd-2-clause", "BSD 3-Clause": "bsd-3-clause", CC0: "cc0-1.0" } as const

const cache = new Map<string, Promise<unknown>>()
const read = async <A, I>(path: string, schema: Schema.Schema<A, I>): Promise<A> => {
  const found = cache.get(path) ?? fetch(`https://huggingface.co/api/models/${path}`, { signal: AbortSignal.timeout(30_000) }).then(response => {
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`)
    return response.json()
  })
  cache.set(path, found)
  return Schema.decodeUnknownSync(schema)(await found)
}

const differences: string[] = []
for (const model of catalog) for (const size of model.sizes) {
  const name = `${model.id} ${size.id}`
  const repository = await read(size.repository, Repository)
  const file = (await read(`${size.repository}/tree/${size.revision}?recursive=true`, Files)).find(({ path }) => path === size.path)
  if (repository.gated !== false || repository.private) differences.push(`${name}: needs an account to download`)
  const license = [repository.cardData?.license ?? "none stated"].flat()
  if (!license.includes(licenses[model.license])) differences.push(`${name}: listed as ${model.license}, published as ${license.join(", ")}`)
  if (file === undefined) differences.push(`${name}: ${size.path} is gone`)
  else if (file.size !== size.bytes || file.lfs?.oid !== size.sha256) differences.push(`${name}: the file is ${file.size} bytes, ${file.lfs?.oid}`)
}
console.log(differences.length === 0 ? "Every model matches Hugging Face." : differences.join("\n"))
process.exit(differences.length === 0 ? 0 : 1)
