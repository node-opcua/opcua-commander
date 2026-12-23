/**
 * What the editor of structured values needs to know about a DataType: is it a
 * scalar, a structure (and its fields, the inherited ones included), a union,
 * or an abstract type for which a concrete one must be chosen.
 *
 * Structures come from the schemas that node-opcua builds from the server's
 * DataTypeDefinition attributes, or from its dictionaries on OPC UA 1.03 servers.
 */
import {
  AttributeIds,
  browseAll,
  BrowseDirection,
  ClientSession,
  coerceNodeId,
  DataType,
  NodeClassMask,
  NodeId,
  resolveNodeId,
  sameNodeId,
} from "node-opcua-client";
import { findBuiltInType } from "node-opcua-factory";
import { findBasicDataType } from "node-opcua-pseudo-session";

interface TypeBase {
  name: string;
  id?: NodeId;
}
export interface ScalarType extends TypeBase {
  kind: "scalar";
  dataType: DataType;
  enumValues?: Map<number, string>;
}
export interface StructureType extends TypeBase {
  kind: "structure" | "union";
  fields: FieldType[];
  /** build the value from the values of its fields */
  create(values: Record<string, unknown>): object;
}
export interface AbstractType extends TypeBase {
  kind: "abstract";
  id: NodeId;
  /** true: any type of structure; false: a Variant, of any type or any number */
  structure: boolean;
}
/** a type that is kept as it is, but not edited (DataValue, DiagnosticInfo, unknown types) */
export interface OpaqueType extends TypeBase {
  kind: "opaque";
  dataType: DataType;
}
export type TypeInfo = ScalarType | StructureType | AbstractType | OpaqueType;

export interface FieldType {
  /** the name in the type definition, e.g. "CodeType" */
  name: string;
  /** the name of the property that holds it, e.g. "codeType" */
  key: string;
  isArray: boolean;
  /** it may be absent */
  optional: boolean;
  /** described when needed: a type may contain itself */
  type(): TypeInfo;
}

export interface TypeChoice {
  name: string;
  load(): Promise<TypeInfo>;
}

const BASE_DATA_TYPE = coerceNodeId("i=24");
const STRUCTURE = coerceNodeId("i=22");

const NUMBERS = {
  integer: [DataType.SByte, DataType.Int16, DataType.Int32, DataType.Int64],
  unsigned: [DataType.Byte, DataType.UInt16, DataType.UInt32, DataType.UInt64],
  real: [DataType.Double, DataType.Float],
};
const BUILT_IN = [
  DataType.Boolean,
  DataType.String,
  ...NUMBERS.real,
  ...NUMBERS.integer,
  ...NUMBERS.unsigned,
  DataType.DateTime,
  DataType.ByteString,
  DataType.Guid,
  DataType.NodeId,
  DataType.ExpandedNodeId,
  DataType.LocalizedText,
  DataType.QualifiedName,
  DataType.StatusCode,
  DataType.XmlElement,
];

const scalarType = (dataType: DataType, name = DataType[dataType], enumValues?: Map<number, string>): ScalarType => ({
  kind: "scalar",
  name,
  dataType,
  enumValues,
});

/** the type of a value of a built-in type */
export function builtInType(dataType: DataType): TypeInfo {
  if (BUILT_IN.includes(dataType)) return scalarType(dataType);
  if (dataType === DataType.Variant) return { kind: "abstract", name: "BaseDataType", id: BASE_DATA_TYPE, structure: false };
  if (dataType === DataType.ExtensionObject) return { kind: "abstract", name: "Structure", id: STRUCTURE, structure: true };
  return { kind: "opaque", name: DataType[dataType] ?? "unknown", dataType };
}

/** the type of a structure, from its node-opcua schema */
export function structureType(schema: any, constructor: new (values: any) => object): StructureType {
  // the inherited fields come first, as in the type definition
  const all: any[] = [];
  for (let s = schema; s; s = s.getBaseSchema?.()) all.unshift(...(s.fields ?? []));
  const isUnion = all.some((f) => f.switchValue !== undefined);
  return {
    kind: isUnion ? "union" : "structure",
    name: schema.name,
    id: schema.dataTypeNodeId,
    fields: all
      .filter((f) => !isUnion || f.switchValue !== undefined)
      .map((f) => ({
        name: f.originalName ?? f.name,
        key: f.name,
        isArray: !!f.isArray,
        optional: f.switchBit !== undefined,
        type: () => fieldType(f, schema),
      })),
    create: (values) => new constructor(values),
  };
}

function fieldType(field: any, owner: any): TypeInfo {
  const name: string = field.fieldType;
  const typedEnum = field.schema?.typedEnum;
  if (field.category === "enumeration" || typedEnum) {
    const values = new Map<number, string>((typedEnum?.enumItems ?? []).map((e: any) => [Number(e.value), String(e.key)]));
    return scalarType(DataType.Int32, name, values.size ? values : undefined);
  }
  if (field.category === "complex") {
    if (field.allowSubTypes || field.schema?.name === "ExtensionObject") {
      return { kind: "abstract", name, id: field.dataType ?? STRUCTURE, structure: true };
    }
    // a type that refers to itself has no schema on the field: the factory knows it
    const info = owner.getDataTypeFactory?.()?.getStructureInfoByTypeName(name);
    if (!info?.constructor) return { kind: "opaque", name, dataType: DataType.ExtensionObject };
    return structureType(info.schema, info.constructor);
  }
  const basic: string = field.schema?.name ?? name;
  if (basic === "Variant" || basic === "BaseDataType") {
    const any = name === "Variant" || name === "BaseDataType";
    return { kind: "abstract", name: any ? "BaseDataType" : name, id: any ? BASE_DATA_TYPE : field.dataType ?? BASE_DATA_TYPE, structure: false };
  }
  let dataType: DataType | undefined;
  try {
    dataType = (DataType as any)[findBuiltInType(basic).name];
  } catch {
    // not a type that node-opcua knows
  }
  if (dataType === undefined) return { kind: "opaque", name, dataType: DataType.Null };
  const type = builtInType(dataType);
  return type.kind === "scalar" ? { ...type, name } : type;
}

/** the type of a structure received from the server */
export function typeOfStructure(value: any): TypeInfo {
  // a structure that could not be decoded has no fields to show
  if (!value?.schema?.fields?.length || !value.constructor?.schema) {
    return { kind: "opaque", name: value?.schema?.name ?? "ExtensionObject", dataType: DataType.ExtensionObject };
  }
  return structureType(value.schema, value.constructor);
}

/** The DataTypes of a server, read when they are needed. */
export class DataTypes {
  private structures = new Map<string, Promise<TypeChoice[]>>();

  constructor(private session: ClientSession, private enumeration: (id: NodeId) => Promise<Map<number, string> | null>) {}

  public async describe(id: NodeId): Promise<TypeInfo> {
    const [browseName, isAbstract] = await this.session.read([
      { nodeId: id, attributeId: AttributeIds.BrowseName },
      { nodeId: id, attributeId: AttributeIds.IsAbstract },
    ]);
    const name = browseName.value?.value?.name ?? id.toString();
    let dataType: DataType;
    try {
      dataType = await findBasicDataType(this.session as any, id);
    } catch {
      return { kind: "opaque", name, id, dataType: DataType.Null };
    }
    if (dataType === DataType.Variant || dataType === DataType.Null) {
      return { kind: "abstract", name, id: dataType === DataType.Null ? BASE_DATA_TYPE : id, structure: false };
    }
    if (dataType === DataType.ExtensionObject) {
      if (sameNodeId(id, STRUCTURE) || isAbstract.value?.value) return { kind: "abstract", name, id, structure: true };
      return this.structure(id);
    }
    const enumValues = dataType === DataType.Int32 ? await this.enumeration(id) : null;
    const type = builtInType(dataType);
    return type.kind === "scalar" ? { ...type, name, id, enumValues: enumValues?.size ? enumValues : undefined } : { ...type, id: type.id ?? id } as TypeInfo;
  }

  private async structure(id: NodeId): Promise<StructureType> {
    // the types are read all together, once per session: read alone, a structure would lose its inherited fields
    const manager = await this.session.extractNamespaceDataType();
    const constructor: any = await manager.getExtensionObjectConstructorFromDataTypeAsync(id);
    return structureType(constructor.schema, constructor);
  }

  /** the concrete types a value of an abstract type can have, the simple ones first */
  public choices(type: AbstractType): { now: TypeChoice[]; more?: Promise<TypeChoice[]> } {
    if (type.structure) return { now: [], more: this.concreteStructures(type.id) };
    const simple = (types: DataType[]) => types.map((t) => ({ name: DataType[t], load: async () => builtInType(t) }));
    if (sameNodeId(type.id, resolveNodeId("i=26"))) return { now: simple([...NUMBERS.real, ...NUMBERS.integer, ...NUMBERS.unsigned]) };
    if (sameNodeId(type.id, resolveNodeId("i=27"))) return { now: simple(NUMBERS.integer) };
    if (sameNodeId(type.id, resolveNodeId("i=28"))) return { now: simple(NUMBERS.unsigned) };
    return { now: simple(BUILT_IN), more: this.concreteStructures(STRUCTURE) };
  }

  private concreteStructures(base: NodeId): Promise<TypeChoice[]> {
    const key = base.toString();
    let found = this.structures.get(key);
    if (!found) {
      found = this.browseStructures(base);
      this.structures.set(key, found);
      found.catch(() => this.structures.delete(key)); // try again the next time
    }
    return found;
  }

  private async browseStructures(base: NodeId): Promise<TypeChoice[]> {
    const baseName = (await this.session.read({ nodeId: base, attributeId: AttributeIds.BrowseName })).value?.value?.name ?? base.toString();
    const names = new Map([[base.toString(), { id: base, name: baseName as string }]]);
    let level: NodeId[] = [base];
    while (level.length) {
      const results = await browseAll(
        this.session,
        level.map((nodeId) => ({
          nodeId,
          referenceTypeId: resolveNodeId("HasSubtype"),
          browseDirection: BrowseDirection.Forward,
          includeSubtypes: true,
          nodeClassMask: NodeClassMask.DataType,
          resultMask: 63,
        }))
      );
      level = [];
      for (const ref of results.flatMap((r) => r.references ?? [])) {
        const id = ref.nodeId as NodeId;
        if (names.has(id.toString())) continue;
        names.set(id.toString(), { id, name: ref.browseName.name ?? id.toString() });
        level.push(id);
      }
    }
    const types = [...names.values()];
    const abstract = await this.session.read(types.map((t) => ({ nodeId: t.id, attributeId: AttributeIds.IsAbstract })));
    return types
      .filter((_, i) => abstract[i].value?.value !== true)
      // the types of the machine before the ones of OPC UA itself
      .sort((a, b) => Number(a.id.namespace === 0) - Number(b.id.namespace === 0) || a.name.localeCompare(b.name))
      .map((t) => ({ name: t.name, load: () => this.structure(t.id) }));
  }
}
