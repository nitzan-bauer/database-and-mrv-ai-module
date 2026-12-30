/**
 * What each table and checkbox of VCS_Project_Description_Template_v5.0A.docx is, read out of the template itself.
 * Tables are counted from 1, top level only, starting at the first section heading (the front matter is dropped).
 * A new template version means checking every entry again — tests/formXml.test.mts fails if they drift.
 */

/**
 * Who may put a value in a field. "ai": Rebeka, from the founder's sources, and the founder. "person": the founder
 * only (a check somebody has to actually perform). "system": computed, or waiting for a model run — Rebeka never.
 */
export type FormFiller = "ai" | "person" | "system";

export type TableSpec = {
  n: number;
  fill?: FormFiller;
  /** Column widths in twentieths of a point, where the template's own break words in the middle. */
  widths?: number[];
} & (
  /** label | value rows. `details` names the rows whose checkbox cell also asks for words. */
  | { kind: "pairs"; from?: number; skipRows?: number[]; details?: Record<number, string> }
  /** A single column: a heading row, then the box to write in. */
  | { kind: "box"; label?: string }
  /** Header row(s), then as many rows as there are things to list. `tail` keeps the last rows as label | value. */
  | { kind: "list"; headerRows?: number; titleCell?: boolean; tail?: number }
  /** A fixed grid: every cell outside `labelCols` below the header is filled. `contextCols` name the row. */
  | { kind: "matrix"; labelCols: number[]; contextCols?: number[] }
  /** Verra's guidance to the author — deleted from the document. */
  | { kind: "guidance" }
);

export const TEMPLATE_TABLE_COUNT = 79;

export const TABLE_SPECS: TableSpec[] = [
  { n: 1, kind: "list" },
  { n: 2, kind: "pairs" },
  { n: 3, kind: "pairs" },
  { n: 4, kind: "guidance" },
  { n: 5, kind: "pairs", from: 1 },
  { n: 6, kind: "box", label: "Justification — within one kilometer of another project" },
  { n: 7, kind: "box", label: "Justification — same project proponent" },
  { n: 8, kind: "box", label: "Justification — same project activity" },
  { n: 9, kind: "box", label: "Justification — start dates within two years" },
  { n: 10, kind: "box", label: "Justification — summed capacity over the limit" },
  { n: 11, kind: "pairs" },
  { n: 12, kind: "pairs" },
  { n: 13, kind: "pairs" },
  { n: 14, kind: "pairs" },
  { n: 15, kind: "pairs", details: { 0: "Crediting period length — years, and how it conforms to the methodology" } },
  { n: 16, kind: "list", tail: 3, fill: "system" },
  { n: 17, kind: "list" },
  { n: 18, kind: "list" },
  { n: 19, kind: "pairs", skipRows: [1] },
  { n: 20, kind: "pairs" },
  { n: 21, kind: "pairs" },
  { n: 22, kind: "pairs" },
  { n: 23, kind: "list" },
  { n: 24, kind: "pairs" },
  { n: 25, kind: "list" },
  { n: 26, kind: "list" },
  { n: 27, kind: "pairs" },
  { n: 28, kind: "pairs" },
  { n: 29, kind: "pairs" },
  { n: 30, kind: "pairs" },
  { n: 31, kind: "pairs" },
  { n: 32, kind: "box", label: "Justification — buyer or seller in the supply chain" },
  { n: 33, kind: "box", label: "Justification — public statement on the website" },
  { n: 34, kind: "guidance" },
  { n: 35, kind: "pairs", details: { 2: "SD contribution indicator name" } },
  { n: 36, kind: "pairs" },
  { n: 37, kind: "pairs" },
  { n: 38, kind: "pairs" },
  { n: 39, kind: "pairs" },
  { n: 40, kind: "list" },
  { n: 41, kind: "matrix", labelCols: [0] },
  { n: 42, kind: "matrix", labelCols: [0] },
  { n: 43, kind: "list" },
  { n: 44, kind: "list" },
  { n: 45, kind: "list" },
  { n: 46, kind: "pairs" },
  { n: 47, kind: "matrix", labelCols: [0] },
  { n: 48, kind: "pairs", skipRows: [2] },
  { n: 49, kind: "matrix", labelCols: [0] },
  { n: 50, kind: "list" },
  { n: 51, kind: "list" },
  { n: 52, kind: "list" },
  { n: 53, kind: "list" },
  { n: 54, kind: "list" },
  { n: 55, kind: "pairs" },
  { n: 56, kind: "list", headerRows: 2, titleCell: true },
  { n: 57, kind: "matrix", labelCols: [0] },
  { n: 58, kind: "matrix", labelCols: [0, 3], contextCols: [1], widths: [500, 1850, 950, 850, 1200, 3301] },
  { n: 59, kind: "pairs" },
  { n: 60, kind: "list" },
  { n: 61, kind: "pairs" },
  { n: 62, kind: "box" },
  { n: 63, kind: "guidance" },
  { n: 64, kind: "pairs" },
  { n: 65, kind: "list" },
  { n: 66, kind: "pairs" },
  { n: 67, kind: "guidance" },
  { n: 68, kind: "pairs" },
  { n: 69, kind: "list" },
  { n: 70, kind: "list", fill: "system" },
  { n: 71, kind: "list", fill: "system" },
  { n: 72, kind: "guidance" },
  { n: 73, kind: "pairs" },
  { n: 74, kind: "list", fill: "system" },
  { n: 75, kind: "list", fill: "system" },
  { n: 76, kind: "list" },
  { n: 77, kind: "pairs" },
  { n: 78, kind: "pairs" },
  { n: 79, kind: "pairs" },
];

export interface ChoiceSpec {
  /** The content-control ids, one per option, in the template's order. "plain" = a bare ☐ glyph before the control. */
  ids: string[];
  options: string[];
  question: string;
  fill?: FormFiller;
}

const yesNo = (yes: string, no: string, question: string, fill?: FormFiller): ChoiceSpec => ({
  ids: [yes, no],
  options: ["Yes", "No"],
  question,
  fill,
});
const yesNoNa = (ids: [string, string, string], question: string): ChoiceSpec => ({ ids, options: ["Yes", "No", "N/A"], question });

const SANCTIONS = "Is the project proponent or an authorized representative ";

export const CHOICE_SPECS: ChoiceSpec[] = [
  yesNo("-47687280", "940493213", "Was registration requested with the other GHG program within the required number of years from the initial crediting period start date?"),
  yesNo("-211965437", "-2045819438", "Is VCS Program registration being requested within 10 years of the initial crediting period start date?"),
  yesNo("41180810", "682160588", "Is VCS Program registration being requested within two years of the date of project inactivity in the other GHG program?"),
  yesNo("-975839879", "-395519726", "Was the other GHG program notified of the intent to register the project with the VCS Program?"),
  yesNo("1681456924", "1321699406", "Is the project applying a methodology with a capacity limit? (eligibility section)"),
  yesNoNa(["-749815085", "-1687206705", "-1299828099"], "Is the project area within one kilometer of another project's project area?"),
  yesNoNa(["-1970430044", "-1265603214", "7257582"], "Does the project have the same project proponent as the other project?"),
  yesNoNa(["695045998", "-562257767", "1914048879"], "Is the project implementing the same project activity as the other project?"),
  yesNoNa(["-2123361572", "-957107285", "233822750"], "Is the project start date within two years of the other project's start date?"),
  yesNoNa(["2145928397", "-1282029432", "1711615294"], "Does the summed capacity of the two projects exceed the methodology's capacity limit?"),
  { ids: ["-664406677", "2144529196"], options: ["Five years", "20–100 years (specify below)"], question: "Crediting period length" },
  { ids: ["-1335066188", "-67117652"], options: ["≤300 000 tCO2e/year (project)", ">300 000 tCO2e/year (large project)"], question: "Project scale" },
  {
    ids: ["-1844849643", "1609774009", "-552388871", "-1745476073", "-678585235"],
    options: [
      "Single instance of a single project activity",
      "Multiple instances of a single project activity",
      "Multiple instances of multiple project activities",
      "Grouped project",
      "Expanding GCS project",
    ],
    question: "Project design",
  },
  yesNo("-79917251", "1657718008", `${SANCTIONS}a politically exposed person?`, "person"),
  yesNo("218015444", "-2066323426", `${SANCTIONS}designated on international sanctions or watch lists?`, "person"),
  yesNo("-1358345193", "1347299530", `${SANCTIONS}owned 50% or more by a sanctioned person or entity?`, "person"),
  yesNo("-210651506", "-730077280", `${SANCTIONS}significantly controlled by a sanctioned person or entity?`, "person"),
  yesNo("1656185402", "-1536415682", "Is the project receiving or seeking credit with another GHG program for these reductions and removals?"),
  yesNo("1509014247", "-2040034833", "Has the project ever been registered with any other GHG program?"),
  yesNo("-213127748", "-1206017746", "Has the project been rejected by any other GHG program?"),
  yesNo("688492230", "-1769618667", "Are the reductions, removals or activities also included in an emissions trading program or binding emission limit?"),
  yesNo("-1861893482", "1813990510", "Has the activity sought, received or planned to receive credit from another GHG-related environmental credit system?"),
  yesNo("plain", "821631530", "Do the project activities affect the emissions footprint of any products that are part of a supply chain?"),
  yesNo("-1986691712", "-206954239", "Are any project proponents or authorized representatives a buyer or seller of those products?"),
  yesNo("-319431264", "-1241645761", "Has the proponent posted the required public statement about those products on its website?"),
  { ids: ["-870534847", "2080787849"], options: ["Official SDG indicator", "Project-specific indicator"], question: "SD contribution indicator type" },
  yesNo("965078494", "-1100954553", "Will any information be excluded from the public version as commercially or program sensitive?"),
  yesNo("402653401", "-823430047", "Is the project located in or adjacent to habitats for rare, threatened or endangered species?"),
  yesNo("-1866137658", "-1233615444", "Are all applied methodologies listed on the Verra website?"),
  yesNo("951821494", "1212994087", "Will all applied methodologies, modules and tools be active on the date the project request is submitted?"),
  yesNo("1554036573", "-564803625", "Is the project applying a methodology with a capacity limit? (methodology section)"),
  yesNoNa(["1993445722", "2046252673", "-120079744"], "Is the baseline scenario still valid?"),
  yesNo("972718137", "1953901007", "Are the project activities mandated by any law or regulatory framework?"),
  yesNo("304899260", "-602033049", "Is the project located in a high-income country?"),
  yesNo("166220305", "-1542521135", "Are laws that mandate the project activities systematically enforced?"),
  yesNo("76871779", "1471935342", "Has the project been approved to participate in Verra's durability pilot?"),
  yesNo("548041549", "-1147511850", "Has the LTA been updated based on monitored data, where relevant?"),
  yesNo("1747538500", "1148171671", "Is the number of GHG credits issued below the LTA?"),
];

/** Checkboxes that are decoration, not a question. */
export const IGNORED_CHECKBOX_IDS = ["115568513"];
