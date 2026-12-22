import assert from "node:assert/strict";

export async function checkInteractions({ send, run, poll }, mode) {
  const settle = () => run("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
  const mouse = (type, point) => send("Input.dispatchMouseEvent", {
    type, ...point, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1,
  });
  const key = async (code, key, windowsVirtualKeyCode) => {
    for (const type of ["keyDown", "keyUp"]) {
      await send("Input.dispatchKeyEvent", {type, code, key, windowsVirtualKeyCode});
    }
    await settle();
  };
  await run(`(() => {
    window.requests = [];
    const bridge = window.__TAURI_INTERNALS__;
    const invoke = bridge.invoke;
    bridge.invoke = (cmd, args) => {
      if (cmd === "timeline_edit" || cmd === "prepare_text_delete") {
        requests.push([cmd, args.command ?? args.selection]);
        return new Promise(() => {});
      }
      if (cmd.includes("play") || cmd.includes("deleted")) requests.push([cmd, args?.request ?? args?.input]);
      return invoke(cmd, args);
    };
  })()`);
  const point = (i, fraction) => run(`(() => {
    const el = document.querySelectorAll(".ProseMirror [data-piece]")[${i}];
    const box = el.getBoundingClientRect();
    return {x:box.x + box.width * ${fraction}, y:box.y + box.height / 2};
  })()`);
  const docks = `[...document.querySelectorAll(".selection-dock, .trace-detail, [aria-label=光标操作]")].filter(el => el.checkVisibility({visibilityProperty:true})).map(el => el.innerText)`;
  async function drag(first, last, reverse) {
    const points = [await point(first, 0.2), await point(last, 0.8)];
    if (reverse) points.reverse();
    await mouse("mousePressed", points[0]);
    await mouse("mouseMoved", await point(Math.floor((first + last) / 2), 0.5));
    await settle();
    assert.deepEqual(await run(docks), []);
    await mouse("mouseMoved", points[1]);
    await mouse("mouseReleased", points[1]);
    await settle();
    await poll(docks + ".length > 0");
    const menus = await run(docks);
    assert.equal(menus.length, 1);
    assert.match(menus[0], /试听所选/);
    const expected = await run(`Array.from(document.querySelectorAll(".ProseMirror [data-piece]"))
      .slice(${first}, ${last+1}).map(el => el.textContent).join("")`);
    assert.equal(await run("getSelection().getRangeAt(0).cloneContents().textContent"), expected);
  }
  async function listen(first, last, shift = 0) {
    await run("requests.length = 0");
    await key("Space", " ", 32);
    const starts = 'requests.filter(([cmd]) => cmd === "wave_play_start")';
    await poll(starts + ".length");
    const calls = await run(starts);
    assert.equal(calls.length, 1);
    const [, request] = calls[0];
    assert.equal(request.startUs, first * 240000 + shift);
    assert.equal(request.endUs, last * 240000 + 220000 + shift);
  }
  await drag(2, 6, false);
  await listen(2, 6);
  if (mode === "delete") {
    const target = await run(`(() => {
      const box = document.querySelector('.selection-dock button[title="删除所选文字和音频"]').getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    await mouse("mousePressed", target);
    await mouse("mouseReleased", target);
    await settle();
    const deletes = 'requests.filter(([cmd]) => cmd === "prepare_text_delete")';
    await poll(deletes + ".length");
    const actions = await run(deletes);
    assert.equal(actions.length, 1);
    const slices = actions[0][1];
    assert.equal(slices.map(s => s.text.slice(s.from, s.to)).join(""), "经过路口后");
    assert.deepEqual(slices.map(s => s.wordId), [2, 3, 4, 5, 6].map(i => "word-" + i));
    return;
  }
  await key("Escape", "Escape", 27);
  assert.deepEqual(await run(docks), []);
  await drag(7, 11, true);
  await listen(7, 11);
  await drag(2, 6, false);
  const deletedPoints = () => run(`[1, 3, 5].map(i => {
    const node = document.querySelector(".deleted-text-body del").firstChild;
    const range = document.createRange();
    range.setStart(node, i);
    range.setEnd(node, i+1);
    const box = range.getBoundingClientRect();
    return {x:box.x + box.width * (i === 5 ? 0.8 : 0.2), y:box.y + box.height / 2};
  })`);
  const deleted = await deletedPoints();
  await mouse("mousePressed", deleted[0]);
  await mouse("mouseMoved", deleted[1]);
  await settle();
  assert.deepEqual(await run(docks), []);
  await mouse("mouseMoved", deleted[2]);
  await mouse("mouseReleased", deleted[2]);
  await settle();
  await poll(docks + ".length > 0");
  const menus = await run(docks);
  assert.equal(menus.length, 1);
  assert.match(menus[0], /恢复所选文字和音频/);
  assert.doesNotMatch(menus[0], /恢复整段|加标记/);
  await run("requests.length = 0");
  await key("Space", " ", 32);
  await poll('requests.some(([cmd]) => cmd === "timeline_deleted_audition")');
  const requests = await run("requests");
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0][1].selection, { start: 1, end: 6 });
  await key("Escape", "Escape", 27);
  assert.deepEqual(await run(docks), []);
  const cursor = await point(10, 0.2);
  await mouse("mousePressed", cursor);
  await mouse("mouseReleased", cursor);
  await settle();
  await run("requests.length = 0");
  await key("Space", " ", 32);
  await poll('requests.some(([cmd]) => cmd === "wave_play_start")');
  const atCursor = await run('requests.filter(([cmd]) => cmd === "wave_play_start")');
  assert.equal(atCursor.length, 1);
  assert.equal(atCursor[0][1].startUs, 10 * 240000);
  assert.equal(atCursor[0][1].endUs, undefined);

  // Over 20 seconds across lines near the end. Eight words were removed
  // earlier, with 20 ms of silence left after the last one.
  const reveal = async i => {
    await run(`document.querySelectorAll(".ProseMirror [data-piece]")[${i}].scrollIntoView({block:"center", behavior:"instant"})`);
    await settle();
  };
  await reveal(1080);
  await drag(1030, 1130, true);
  await listen(1030, 1130, 20000);
  await key("Escape", "Escape", 27);
  await reveal(0);
  // Repeat in reverse and check what the restore button submits.
  const [end, middle, start] = await deletedPoints();
  await mouse("mousePressed", start);
  await mouse("mouseMoved", middle);
  await mouse("mouseMoved", end);
  await mouse("mouseReleased", end);
  await poll(docks + ".length === 1");
  const button = await run(`(() => {
    const el = [...document.querySelectorAll(".trace-detail button")]
      .find(b => b.textContent === "恢复所选文字和音频");
    const box = el.getBoundingClientRect();
    return {x:box.x + box.width / 2, y:box.y + box.height / 2};
  })()`);
  await mouse("mousePressed", button);
  await mouse("mouseReleased", button);
  const edits = 'requests.filter(([cmd]) => cmd === "timeline_edit")';
  await poll(edits + ".length");
  const commands = await run(edits);
  assert.equal(commands.length, 1);
  const restore = commands[0][1];
  assert.equal(restore.op, "restore_delete");
  assert.equal(restore.deleteId, requests[0][1].deleteId);
  assert.deepEqual(restore.selection, requests[0][1].selection);
}
