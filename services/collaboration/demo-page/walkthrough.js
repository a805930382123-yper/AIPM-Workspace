/* global document */

(() => {
  const list = document.getElementById('story-steps');
  const steps = [...list.children];
  const progress = document.getElementById('walkthrough-progress');
  const check = document.getElementById('walkthrough-check');
  const previous = document.getElementById('previous-step');
  const next = document.getElementById('next-step');
  let current = 0;

  function showStep() {
    const checking = current === steps.length;
    list.toggleAttribute('data-single', !checking);
    steps.forEach((step, index) => (step.hidden = !checking && index !== current));
    progress.textContent = checking ? '核对结果' : `步骤 ${current + 1} / ${steps.length}`;
    check.hidden = !checking;
    previous.disabled = current === 0;
    next.textContent = current === steps.length - 1 ? '核对结果' : '下一步';
    next.hidden = checking;
  }

  next.addEventListener('click', () => {
    current += 1;
    showStep();
    if (next.hidden) previous.focus();
  });

  previous.addEventListener('click', () => {
    current -= 1;
    showStep();
    if (previous.disabled) next.focus();
  });

  document.getElementById('restart').addEventListener('click', () => {
    current = 0;
    showStep();
  });

  showStep();
})();
