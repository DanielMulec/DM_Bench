/** The texts that DM Bench itself hands a Harness, in a message of its own or in one of the user's. */
export const wordsForTheHarness = {
  "session.lateAnswer":
    "DM Bench was restarted before I could answer. Here is what I say to it now.",
  "session.lateAnswer.several":
    "DM Bench was restarted before I could answer. Here is what I say to each question now.",
  "session.lateAnswer.pair": "You asked: {question}\nMy answer: {answer}",
  "harness.goOn":
    "This message is from DM Bench, the program you run in, not from the user. DM Bench was restarted in the middle of your work, which ended before it was done. Take the work up again and finish it. The last command you ran or file you changed may be done, half done or still under way: look at how things stand before you do it a second time.",
  "harness.goOn.tasksEnded":
    "The background tasks that were still running in this conversation were ended by the restart. They report nothing any more: start again those you still need.",
} as const;
