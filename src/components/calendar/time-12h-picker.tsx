"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { to12HourParts, to24HourString } from "@/lib/calendar/validation";

const HOURS_12 = Array.from({ length: 12 }, (_, i) =>
  String(i + 1).padStart(2, "0"),
);

const MINUTES_60 = Array.from({ length: 60 }, (_, i) =>
  String(i).padStart(2, "0"),
);

interface Time12HourPickerProps {
  /** 24-hour "HH:mm" string for form state compatibility */
  value: string;
  onChange: (next24: string) => void;
  disabled?: boolean;
  idPrefix?: string;
}

export function Time12HourPicker({
  value,
  onChange,
  disabled = false,
  idPrefix = "time",
}: Time12HourPickerProps) {
  const parts = to12HourParts(value);

  const updatePart = (patch: Partial<typeof parts>) => {
    onChange(to24HourString({ ...parts, ...patch }));
  };

  return (
    <div className="grid grid-cols-3 gap-1.5">
      <Select
        value={parts.hour12}
        onValueChange={(v) => v && updatePart({ hour12: v })}
        disabled={disabled}
      >
        <SelectTrigger
          id={`${idPrefix}-hour`}
          aria-label="Hour"
          className="h-9 w-full px-2 text-xs"
        >
          <SelectValue>{parts.hour12}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {HOURS_12.map((h) => (
            <SelectItem key={h} value={h}>
              {h}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select
        value={parts.minute}
        onValueChange={(v) => v && updatePart({ minute: v })}
        disabled={disabled}
      >
        <SelectTrigger
          id={`${idPrefix}-minute`}
          aria-label="Minute"
          className="h-9 w-full px-2 text-xs"
        >
          <SelectValue>{parts.minute}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {MINUTES_60.map((m) => (
            <SelectItem key={m} value={m}>
              {m}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select
        value={parts.period}
        onValueChange={(v) =>
          (v === "AM" || v === "PM") && updatePart({ period: v })
        }
        disabled={disabled}
      >
        <SelectTrigger
          id={`${idPrefix}-period`}
          aria-label="AM or PM"
          className="h-9 w-full px-2 text-xs font-medium"
        >
          <SelectValue>{parts.period}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="AM">AM</SelectItem>
          <SelectItem value="PM">PM</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}
