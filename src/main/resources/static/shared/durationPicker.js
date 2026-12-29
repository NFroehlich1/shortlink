export const maximumDays = 365;
const hoursPerDay = 24;
const minutesPerHour = 60;
const maximumByUnit = {
  d: maximumDays,
  h: maximumDays * hoursPerDay,
  m: maximumDays * hoursPerDay * minutesPerHour
};

export function isValidDuration(value) {
  return typeof value === 'string' && /^[1-9]\d*[mhd]$/.test(value)
    && Number(value.slice(0, -1)) <= maximumByUnit[value.at(-1)];
}

export function durationPicker(container, onSelect) {
  const choices = Array.from(container.querySelectorAll('.presets button'));
  const unit = container.querySelector('select');
  const amount = container.querySelector('input');
  const custom = container.querySelector('.custom');
  const error = container.querySelector('small');
  amount.max = maximumByUnit[unit.value];
  let preset;
  function clearError() {
    error.textContent = '';
    amount.removeAttribute('aria-invalid');
  }
  function select(value) {
    clearError();
    preset = value;
    for (const choice of choices) choice.setAttribute('aria-pressed', choice.value === value);
    custom.hidden = value !== 'custom';
    amount.disabled = custom.hidden;
  }
  amount.oninput = clearError;
  unit.oninput = () => {
    clearError();
    amount.max = maximumByUnit[unit.value];
  };
  for (const choice of choices) {
    choice.onclick = () => {
      select(choice.value);
      if (!custom.hidden) {
        amount.focus();
        amount.select();
      }
      onSelect(choice.value);
    };
  }
  return {
    read() {
      if (preset !== 'custom') return preset;
      if (amount.validity.valid) return String(amount.valueAsNumber) + unit.value;
      error.textContent = 'Enter a whole number from 1 to ' + Number(amount.max).toLocaleString('en') + '.';
      amount.setAttribute('aria-invalid', 'true');
      amount.focus();
      return null;
    },
    set(value) {
      const isCustom = value && !choices.some(choice => choice.value === value);
      unit.value = isCustom ? value.at(-1) : 'd';
      amount.value = isCustom ? value.slice(0, -1) : '3';
      amount.max = maximumByUnit[unit.value];
      select(isCustom ? 'custom' : value);
    }
  };
}
