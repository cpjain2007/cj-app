// Shared task lists, stored in Firebase. Who can see and change what is enforced by firestore.rules.
import { initializeApp } from "./vendor/firebase-app.js";
import {
  initializeAuth, indexedDBLocalPersistence, connectAuthEmulator, onAuthStateChanged, signOut,
  createUserWithEmailAndPassword, signInWithEmailAndPassword, updateProfile,
  sendEmailVerification, sendPasswordResetEmail, applyActionCode, verifyPasswordResetCode, confirmPasswordReset,
} from "./vendor/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator,
  collection, doc, query, where, onSnapshot, addDoc, updateDoc, deleteDoc, getDocsFromServer, writeBatch,
  arrayUnion, arrayRemove, deleteField, serverTimestamp, terminate, clearIndexedDbPersistence,
} from "./vendor/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const $ = (id) => document.getElementById(id);
const root = $("tasks-view");

let auth, db;
let active = false; // is a Tasks screen showing?
let listId = null; // the open list, or null for the overview
let listeners = [];

/* ---------- Helpers ---------- */

// Builds an element. Text is always inserted as text, never as HTML, because other people write it.
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c !== null));
  return node;
}

const field = (label, input) => h("label", { className: "stacked" }, label, input);
const button = (text, onclick, className = "button") => h("button", { type: "button", className, onclick }, text);

function say(text, isError = false) {
  $("tasks-message").textContent = text;
  $("tasks-message").hidden = !text;
  $("tasks-message").classList.toggle("error", isError);
}

const ERRORS = {
  "auth/invalid-credential": "That email and password don't match.",
  "auth/wrong-password": "That email and password don't match.",
  "auth/user-not-found": "That email and password don't match.",
  "auth/invalid-email": "That email address doesn't look right.",
  "auth/email-already-in-use": "There is already an account with that email. Sign in instead.",
  "auth/expired-action-code": "That link has expired. Ask for a new one in CJ.",
  "auth/invalid-action-code": "That link has already been used or replaced by a newer one.",
  "auth/weak-password": "Choose a longer password.",
  "auth/password-does-not-meet-requirements": "Choose a stronger password.",
  "auth/too-many-requests": "Too many attempts. Wait a few minutes and try again.",
  "auth/network-request-failed": "You appear to be offline. Connect and try again.",
  "permission-denied": "You don't have access to do that.",
  "unavailable": "You appear to be offline. Connect and try again.",
  "resource-exhausted": "The free daily limit has been reached. Try again tomorrow.",
};
const explain = (error) => {
  console.warn(error);
  say(ERRORS[error.code] ?? "Something went wrong. Please try again.", true);
};

// Saves show on this phone at once and sync when there is a connection, so callers do not wait for them.
const save = (promise) => void promise.catch(explain);

function form(onsubmit, ...children) {
  return h("form", {
    onsubmit: async (event) => {
      event.preventDefault();
      say("");
      const submit = event.target.querySelector("[type=submit]");
      submit.disabled = true;
      try {
        await onsubmit(event.target);
      } catch (error) {
        explain(error);
      } finally {
        submit.disabled = false;
      }
    },
  }, ...children);
}

const today = () => {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
};
const showDate = (due) =>
  new Date(`${due}T00:00`).toLocaleDateString(undefined, {
    weekday: "short", day: "numeric", month: "short",
    year: due.slice(0, 4) === today().slice(0, 4) ? undefined : "numeric",
  });

/* ---------- Entry points, called by app.js ---------- */

export function show(id) {
  active = true;
  listId = id;
  say("");
  if (!firebaseConfig) {
    root.replaceChildren(h("p", { className: "card" }, "Shared tasks are not connected yet."));
    return;
  }
  if (!auth) start();
  else render();
}

export function hide() {
  active = false;
  stopListening();
}

function start() {
  const app = initializeApp(firebaseConfig);
  auth = initializeAuth(app, { persistence: indexedDBLocalPersistence });
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
  if (firebaseConfig.emulator) {
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    connectFirestoreEmulator(db, "127.0.0.1", 8080);
  }
  root.replaceChildren(h("p", { className: "note" }, "Loading…"));
  onAuthStateChanged(auth, () => active && render());
  // People return here after tapping the link in the confirmation email.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && active && auth.currentUser && !auth.currentUser.emailVerified) {
      checkVerified().catch(() => {});
    }
  });
}

function stopListening() {
  listeners.forEach((stop) => stop());
  listeners = [];
}

function render() {
  stopListening();
  const user = auth.currentUser;
  if (!user) showSignIn();
  else if (!user.emailVerified) showVerify(user);
  else if (listId) showList(user, listId);
  else showLists(user);
}

/* ---------- Account ---------- */

function showSignIn(creating = false) {
  const email = h("input", { type: "email", name: "email", autocomplete: "username", required: true });
  root.replaceChildren(
    form(
      async (f) => {
        if (creating) {
          const name = f.elements.name.value.trim();
          const { user } = await createUserWithEmailAndPassword(auth, email.value, f.elements.password.value);
          await updateProfile(user, { displayName: name });
          await sendEmailVerification(user);
          render();
        } else {
          await signInWithEmailAndPassword(auth, email.value, f.elements.password.value);
        }
      },
      h("div", { className: "card" },
        h("h2", {}, creating ? "Create an account" : "Sign in to shared tasks"),
        creating
          ? field("Your name (others on your lists see this)",
              h("input", { name: "name", autocomplete: "name", maxLength: 60, required: true, pattern: ".*\\S.*" }))
          : null,
        field("Email", email),
        field("Password", h("input", {
          type: "password", name: "password", required: true, minLength: creating ? 8 : 1,
          autocomplete: creating ? "new-password" : "current-password",
          placeholder: creating ? "At least 8 characters" : "",
        })),
        h("button", { type: "submit", className: "button primary" }, creating ? "Create account" : "Sign in"),
      )
    ),
    h("div", { className: "actions" },
      button(creating ? "I already have an account" : "Create an account", () => {
        say("");
        showSignIn(!creating);
      }, "link"),
      creating ? null : button("Forgot password?", async () => {
        if (!email.reportValidity()) return;
        try {
          await sendPasswordResetEmail(auth, email.value);
          say(`If ${email.value} has an account, a reset link is on its way. Check spam too.`);
        } catch (error) {
          explain(error);
        }
      }, "link"),
    )
  );
}

// Handles the links in "confirm your email" and "reset your password" emails.
export async function showEmailLink(params) {
  active = false; // keep the normal screens from replacing this one
  if (!auth) start();
  const mode = params.get("mode");
  const code = params.get("oobCode");
  const finish = (title) => {
    say("");
    root.replaceChildren(h("div", { className: "card" },
      h("h2", {}, title),
      h("p", {}, "If CJ is on your Home Screen, go back to it there. Otherwise, continue here."),
      button("Continue", () => show(null), "button primary")));
  };

  if (mode === "verifyEmail") {
    // Needs a tap, because some email services open links automatically and would use up the code.
    root.replaceChildren(h("div", { className: "card" },
      h("h2", {}, "Confirm your email"),
      button("Confirm", async () => {
        try {
          await applyActionCode(auth, code);
          if (auth.currentUser) {
            await auth.currentUser.reload();
            await auth.currentUser.getIdToken(true);
          }
          finish("Email confirmed");
        } catch (error) {
          explain(error);
        }
      }, "button primary")));
  } else if (mode === "resetPassword") {
    try {
      const email = await verifyPasswordResetCode(auth, code);
      root.replaceChildren(form(
        async (f) => {
          await confirmPasswordReset(auth, code, f.elements.password.value);
          finish("Password changed");
        },
        h("div", { className: "card" },
          h("h2", {}, "Choose a new password"),
          h("p", { className: "note" }, email),
          field("New password", h("input", {
            type: "password", name: "password", required: true, minLength: 8,
            autocomplete: "new-password", placeholder: "At least 8 characters",
          })),
          h("button", { type: "submit", className: "button primary" }, "Save password"))));
    } catch (error) {
      root.replaceChildren(button("Go to sign in", () => show(null)));
      explain(error);
    }
  } else {
    show(null);
    say("CJ can't open that kind of link.", true);
  }
}

async function checkVerified() {
  const user = auth.currentUser;
  await user.reload();
  if (!user.emailVerified) return false;
  await user.getIdToken(true); // the server reads the confirmed status from a fresh token
  say("");
  if (active) render();
  return true;
}

function showVerify(user) {
  root.replaceChildren(
    h("div", { className: "card" },
      h("h2", {}, "Confirm your email"),
      h("p", {}, `We sent a link to ${user.email}. Open it, then come back here. If you can't see it, check spam.`),
      button("I've confirmed it", async () => {
        try {
          if (!(await checkVerified())) say("Not confirmed yet. Open the link in the email first.");
        } catch (error) {
          explain(error);
        }
      }, "button primary"),
    ),
    h("div", { className: "actions" },
      button("Send it again", async () => {
        try {
          await sendEmailVerification(user);
          say("Sent. It can take a minute to arrive.");
        } catch (error) {
          explain(error);
        }
      }, "link"),
      button("Use another account", leaveAccount, "link"),
    )
  );
}

async function leaveAccount() {
  if (!navigator.onLine && !confirm("You are offline. Changes that haven't synced yet will be lost. Sign out?")) return;
  stopListening();
  active = false;
  await signOut(auth);
  // Remove this person's lists from the phone.
  await terminate(db);
  await clearIndexedDbPersistence(db).catch(() => {});
  location.hash = "#/tasks";
  location.reload();
}

/* ---------- All lists ---------- */

function showLists(user) {
  const invites = h("div");
  const lists = h("div", {}, h("p", { className: "note" }, "Loading…"));

  root.replaceChildren(
    invites,
    lists,
    form(
      async (f) => {
        const name = f.elements.name.value.trim();
        if (!name) return;
        save(addDoc(collection(db, "lists"), {
          name,
          ownerId: user.uid,
          memberIds: [user.uid],
          members: { [user.uid]: user.displayName || user.email },
          invites: [],
          createdAt: serverTimestamp(),
        }));
        f.reset();
      },
      h("div", { className: "inline" },
        h("input", { name: "name", maxLength: 60, required: true, placeholder: "New list, such as Home", ariaLabel: "New list name" }),
        h("button", { type: "submit", className: "button primary" }, "Add"),
      )
    ),
    h("div", { className: "actions" },
      h("span", { className: "note" }, user.email),
      button("Sign out", leaveAccount, "link"),
    )
  );

  const all = collection(db, "lists");
  listeners.push(
    onSnapshot(query(all, where("memberIds", "array-contains", user.uid)), (snap) => {
      const found = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name));
      lists.replaceChildren(...found.map((list) =>
        h("a", { className: "card row", href: `#/tasks/${list.id}` },
          h("span", {}, h("strong", {}, list.name),
            h("small", {}, list.memberIds.length === 1 ? "Only you" : Object.values(list.members).join(", "))),
          h("span", { className: "chevron", ariaHidden: "true" }, "›"))
      ));
      if (!found.length) {
        lists.append(h("p", { className: "card" }, "No lists yet. Add one below, then invite people to it."));
      }
    }, explain),

    onSnapshot(query(all, where("invites", "array-contains", user.email)), (snap) => {
      invites.replaceChildren(...snap.docs.map((d) => {
        const list = d.data();
        return h("div", { className: "card" },
          h("p", {}, `${list.members[list.ownerId]} invited you to “${list.name}”.`),
          h("div", { className: "inline" },
            button("Join", () => save(updateDoc(d.ref, {
              memberIds: arrayUnion(user.uid),
              [`members.${user.uid}`]: user.displayName || user.email,
              invites: arrayRemove(user.email),
            })), "button primary"),
            button("Decline", () => save(updateDoc(d.ref, { invites: arrayRemove(user.email) }))),
          ));
      }));
    }, explain)
  );
}

/* ---------- One list ---------- */

function showList(user, id) {
  const ref = doc(db, "lists", id);
  const tasksRef = collection(ref, "tasks");
  let list = null;
  let tasks = [];

  const assignee = h("select", { name: "assignee" });
  const open = h("div", { className: "tasks" });
  const done = h("div", { className: "tasks" });
  const doneSummary = h("summary");
  const doneCard = h("details", { className: "card", hidden: true }, doneSummary, done);
  const people = h("div");

  const inviteForm = form(
    async (f) => {
      const email = f.elements.email.value.trim().toLowerCase();
      save(updateDoc(ref, { invites: arrayUnion(email) }));
      f.reset();
      const text = `Join my "${list.name}" task list in CJ. Open ${location.origin}${location.pathname}#/tasks ` +
        `in Safari and create an account with ${email}.`;
      say(`${email} can now join. No email is sent, so let them know.`);
      if (navigator.share) {
        $("tasks-message").append(" ", button("Send them the link", () => navigator.share({ text }).catch(() => {}), "link"));
      }
    },
    h("div", { className: "inline" },
      h("input", { type: "email", name: "email", required: true, placeholder: "Invite by email", ariaLabel: "Invite by email", autocomplete: "off" }),
      h("button", { type: "submit", className: "button" }, "Invite"),
    )
  );
  inviteForm.hidden = true;

  root.replaceChildren(
    form(
      async (f) => {
        const title = f.elements.title.value.trim();
        if (!title) return;
        save(addDoc(tasksRef, {
          title,
          assignee: assignee.value || null,
          due: f.elements.due.value || null,
          done: false,
          createdBy: user.uid,
          createdAt: serverTimestamp(),
        }));
        f.reset();
      },
      h("div", { className: "card" },
        h("div", { className: "inline" },
          h("input", { name: "title", maxLength: 200, required: true, placeholder: "New task", ariaLabel: "New task", enterKeyHint: "done" }),
          h("button", { type: "submit", className: "button primary" }, "Add"),
        ),
        h("div", { className: "pair" }, field("For", assignee), field("Due", h("input", { type: "date", name: "due" }))),
      )
    ),
    h("div", { className: "card" }, open),
    doneCard,
    h("div", { className: "card" }, h("h2", {}, "People"), people, inviteForm),
  );

  const nameOf = (uid) => (uid === user.uid ? "You" : list.members[uid] ?? "Someone who left");
  function fillPeople(select, selected) {
    const ids = [...list.memberIds];
    if (selected && !ids.includes(selected)) ids.push(selected);
    select.replaceChildren(
      h("option", { value: "" }, "Anyone"),
      ...ids.map((uid) => h("option", { value: uid }, nameOf(uid)))
    );
    select.value = selected ?? "";
  }

  function taskRow(task) {
    const late = !task.done && task.due && task.due < today();
    const meta = [
      task.assignee ? nameOf(task.assignee) : null,
      task.due ? (late ? `Overdue: ${showDate(task.due)}` : task.due === today() ? "Today" : showDate(task.due)) : null,
    ].filter(Boolean).join(" · ");
    return h("div", { className: "task" },
      h("input", {
        type: "checkbox", checked: task.done, ariaLabel: `Done: ${task.title}`,
        onchange: (e) => save(updateDoc(doc(tasksRef, task.id), { done: e.target.checked })),
      }),
      h("button", { type: "button", className: "task-text", onclick: () => editTask(task) },
        h("span", {}, task.title),
        meta ? h("small", { className: late ? "late" : "" }, meta) : null)
    );
  }

  function drawTasks() {
    if (!list) return;
    const byDue = (a, b) =>
      (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.createdAt.toMillis() - b.createdAt.toMillis();
    const todo = tasks.filter((t) => !t.done).sort(byDue);
    const finished = tasks.filter((t) => t.done).sort(byDue);
    open.replaceChildren(...todo.map(taskRow));
    if (!todo.length) open.append(h("p", { className: "note" }, tasks.length ? "All done." : "No tasks yet."));
    done.replaceChildren(...finished.map(taskRow));
    doneSummary.textContent = `Done (${finished.length})`;
    doneCard.hidden = !finished.length;
  }

  function editTask(task) {
    const who = h("select", { name: "assignee" });
    fillPeople(who, task.assignee);
    const dialog = h("dialog", { onclose: () => dialog.remove() },
      form(
        async (f) => {
          const title = f.elements.title.value.trim();
          if (!title) return;
          save(updateDoc(doc(tasksRef, task.id), {
            title, assignee: who.value || null, due: f.elements.due.value || null,
          }));
          dialog.close();
        },
        h("h2", {}, "Edit task"),
        field("Task", h("input", { name: "title", maxLength: 200, required: true, value: task.title })),
        h("div", { className: "pair" }, field("For", who),
          field("Due", h("input", { type: "date", name: "due", value: task.due ?? "" }))),
        h("div", { className: "inline end" },
          button("Delete", () => {
            if (!confirm(`Delete “${task.title}”?`)) return;
            save(deleteDoc(doc(tasksRef, task.id)));
            dialog.close();
          }, "button danger"),
          button("Cancel", () => dialog.close()),
          h("button", { type: "submit", className: "button primary" }, "Save"),
        )
      )
    );
    document.body.append(dialog);
    dialog.showModal();
  }

  function removePerson(uid) {
    return updateDoc(ref, { memberIds: arrayRemove(uid), [`members.${uid}`]: deleteField() });
  }

  async function deleteList() {
    if (!confirm(`Delete “${list.name}” and all its tasks for everyone?`)) return;
    try {
      const { docs } = await getDocsFromServer(tasksRef);
      for (let i = 0; i < docs.length; i += 400) {
        const batch = writeBatch(db);
        docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
      stopListening();
      await deleteDoc(ref);
      location.hash = "#/tasks";
    } catch (error) {
      explain(error);
    }
  }

  function drawPeople() {
    const owner = list.ownerId === user.uid;
    people.replaceChildren(
      ...list.memberIds.map((uid) =>
        h("div", { className: "person" },
          h("span", {}, nameOf(uid), uid === list.ownerId ? h("small", {}, " (owner)") : null),
          owner && uid !== user.uid
            ? button("Remove", () => confirm(`Remove ${nameOf(uid)} from this list?`) && save(removePerson(uid)), "link")
            : null)),
      ...list.invites.map((email) =>
        h("div", { className: "person" },
          h("span", {}, email, h("small", {}, " (invited)")),
          owner ? button("Cancel", () => save(updateDoc(ref, { invites: arrayRemove(email) })), "link") : null)),
      h("div", { className: "person" },
        owner
          ? button("Delete this list", deleteList, "link danger")
          : button("Leave this list", () => {
              if (!confirm(`Leave “${list.name}”?`)) return;
              stopListening();
              save(removePerson(user.uid));
              location.hash = "#/tasks";
            }, "link danger")),
    );
    inviteForm.hidden = !owner;
  }

  const gone = () => {
    stopListening();
    location.hash = "#/tasks";
    setTimeout(() => say("That list was deleted, or you are no longer on it."), 100);
  };
  const lost = (error) => (error.code === "permission-denied" ? gone() : explain(error));

  // A new list may still be on its way to the server, which refuses its tasks until it arrives.
  // In that case, ask for the tasks again once the list has been saved.
  let saving = false;
  let retry = null;
  function listenToTasks() {
    const startedWhileSaving = saving;
    listeners.push(onSnapshot(tasksRef, (snap) => {
      tasks = snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
      drawTasks();
    }, (error) => {
      if (error.code !== "permission-denied" || !startedWhileSaving) lost(error);
      else if (saving) retry = listenToTasks;
      else listenToTasks();
    }));
  }

  listeners.push(
    onSnapshot(ref, { includeMetadataChanges: true }, (snap) => {
      if (!snap.exists()) {
        if (!snap.metadata.fromCache) gone();
        else say("This list isn't saved on this phone. Connect to load it.");
        return;
      }
      const first = !list;
      list = snap.data();
      saving = snap.metadata.hasPendingWrites;
      $("title").textContent = list.name;
      fillPeople(assignee, assignee.value);
      drawPeople();
      drawTasks();
      if (first) listenToTasks();
      if (!saving && retry) {
        const again = retry;
        retry = null;
        again();
      }
    }, lost)
  );
}
