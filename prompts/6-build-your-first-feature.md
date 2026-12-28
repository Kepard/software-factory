Now use the fleet for real work. I want to build: <what, for whom, and why>

Go through the steps one by one, and wait for my yes after each one:

1. **Spec.** Check that `main` has the fleet from prompts 1 to 5. Make a feature branch from it. Then follow `.agents/skills/spec-it/SKILL.md`. Mark each thing that I did not decide with [OPEN].
2. **Grill.** Follow `.agents/skills/grill/SKILL.md`. One question at a time, and each answer goes into the spec.
3. **Plan.** Follow `.agents/skills/plan/SKILL.md`. Show me the tasks and the issues before you create them.
4. **Check.** We are on a feature branch, `git status` is clean, and `bun fleet setup` finds everything.
5. **Start.** Give me the command `bun fleet up specs/<name>` for my own terminal. Do not run it yourself.

While the fleet works, I look at the view and answer what is under QUESTIONS.

When all tasks are done, compare the result with each requirement of the spec and show me what is missing.
Then ask me what annoyed me. Write a rule in `AGENTS.md` for each mistake that came back.

To show the fleet to other people, use `prompts/7-show-the-fleet.md`.
