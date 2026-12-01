import { describe, expect, it } from "vitest";
import { autoAnswer, hasSkill, type AutoContext } from "@/lib/profile/auto-answer";

const YN = ["Yes", "No"];
const NODE_Q = "Do you have experience with a backend framework, particularly Node.js?";
const WEB_Q = "Are you proficient in HTML, JavaScript, and CSS?";
const ctx = (resumeText: string, skills?: string[]): AutoContext => ({ resumeText, resume: null, skills });

describe("skill Yes/No questions answer from the resume's skills (aliases)", () => {
  it("Node.js matches Node, NodeJS, node.js and Express in the resume", () => {
    for (const s of ["Skills: Node, Python", "Skills: NodeJS", "Built services in node.js", "Built REST APIs with Express"])
      expect(autoAnswer(NODE_Q, YN, ctx(s), "choice")).toBe("Yes");
  });
  it("HTML/JavaScript/CSS matches JavaScript, CSS, TypeScript or React", () => {
    for (const s of ["Skills: JavaScript", "Skills: CSS3, Sass", "Languages: TypeScript", "Built React dashboards"])
      expect(autoAnswer(WEB_Q, YN, ctx(s), "choice")).toBe("Yes");
  });
  it("case-insensitive", () => {
    expect(autoAnswer(NODE_Q, YN, ctx("skills: NODEJS"), "choice")).toBe("Yes");
    expect(hasSkill("JAVASCRIPT and css", "JavaScript")).toBe(true);
  });
  it("uses the active profile's saved skills", () => {
    expect(autoAnswer(NODE_Q, YN, ctx("Python and Java engineer", ["Node.js"]), "choice")).toBe("Yes");
  });
  it("uses the parsed resume's skills section", () => {
    const c: AutoContext = { resumeText: "Python engineer", resume: { skillCategories: [{ name: "Web", skills: ["HTML5", "CSS"] }], workExperience: [] } as never };
    expect(autoAnswer(WEB_Q, YN, c, "choice")).toBe("Yes");
  });
  it("keeps the honest No when the resume does not have it", () => {
    const resume = "Built Python/FastAPI and Java Spring Boot microservices on AWS with Kafka. Skills: Python, Java, SQL";
    expect(autoAnswer(NODE_Q, YN, ctx(resume), "choice")).toBe("No");
    expect(autoAnswer(WEB_Q, YN, ctx(resume), "choice")).toBe("No");
  });
  it("does not take a node in an unrelated word", () => {
    expect(hasSkill("Worked on nodemon-free graph pipelines", "Node.js")).toBe(false);
  });
});
