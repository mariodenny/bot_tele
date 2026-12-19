import { HrisRepository } from './HrisRepository.js';
import { SettingService } from '../setting/SettingService.js';

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function getLocalDateAndDateTime(now = new Date()) {
  const year = now.getFullYear();
  const month = pad2(now.getMonth() + 1);
  const day = pad2(now.getDate());
  const hours = pad2(now.getHours());
  const minutes = pad2(now.getMinutes());
  const seconds = pad2(now.getSeconds());

  return {
    date: `${year}-${month}-${day}`,
    dateTime: `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`,
    hhmm: `${hours}:${minutes}`,
  };
}

function generateEmployeeCode(telegramUserId = null) {
  if (telegramUserId) {
    return `EMP-${String(telegramUserId).slice(-6)}`;
  }
  return `EMP-${Date.now().toString().slice(-6)}`;
}

export const HrisService = {
  async listEmployees() {
    return HrisRepository.findAllEmployees();
  },

  async countActiveEmployees() {
    return HrisRepository.countEmployees();
  },

  async registerEmployee({
    employeeCode = null,
    telegramUserId = null,
    telegramUsername = null,
    fullName,
    department = 'General',
    position = 'Staff',
  }) {
    if (!fullName || !fullName.trim()) {
      throw new Error('Employee full name is required.');
    }

    const parsedTgId =
      telegramUserId !== null && telegramUserId !== undefined && String(telegramUserId).trim() !== ''
        ? Number(telegramUserId)
        : null;

    if (parsedTgId !== null && !Number.isNaN(parsedTgId)) {
      const existingByTg = await HrisRepository.findEmployeeByTelegramId(parsedTgId);
      if (existingByTg) {
        return HrisRepository.updateEmployee(existingByTg.id, {
          fullName: fullName.trim(),
          department: (department || existingByTg.department || 'General').trim(),
          position: (position || existingByTg.position || 'Staff').trim(),
          status: 'active',
          telegramUserId: parsedTgId,
          telegramUsername: telegramUsername || existingByTg.telegram_username,
        });
      }
    }

    const code = (employeeCode && employeeCode.trim()) || generateEmployeeCode(parsedTgId);

    return HrisRepository.createEmployee({
      employeeCode: code,
      telegramUserId: Number.isNaN(parsedTgId) ? null : parsedTgId,
      telegramUsername: telegramUsername ? telegramUsername.replace(/^@/, '') : null,
      fullName: fullName.trim(),
      department: (department || 'General').trim(),
      position: (position || 'Staff').trim(),
      status: 'active',
    });
  },

  async updateEmployee(id, payload) {
    const existing = await HrisRepository.findEmployeeById(Number(id));
    if (!existing) throw new Error('Employee not found.');

    const parsedTgId =
      payload.telegram_user_id && String(payload.telegram_user_id).trim() !== ''
        ? Number(payload.telegram_user_id)
        : null;

    return HrisRepository.updateEmployee(Number(id), {
      fullName: (payload.full_name || existing.full_name).trim(),
      department: (payload.department || existing.department).trim(),
      position: (payload.position || existing.position).trim(),
      status: payload.status === 'inactive' ? 'inactive' : 'active',
      telegramUserId: Number.isNaN(parsedTgId) ? null : parsedTgId,
      telegramUsername: payload.telegram_username
        ? payload.telegram_username.replace(/^@/, '').trim()
        : null,
    });
  },

  async deleteEmployee(id) {
    await HrisRepository.deleteEmployee(Number(id));
  },

  async getOrAutoRegisterTelegramEmployee(telegramUser) {
    let employee = await HrisRepository.findEmployeeByTelegramId(telegramUser.id);
    if (!employee) {
      const fullName =
        [telegramUser.first_name, telegramUser.last_name].filter(Boolean).join(' ') ||
        telegramUser.username ||
        `User ${telegramUser.id}`;

      employee = await this.registerEmployee({
        telegramUserId: telegramUser.id,
        telegramUsername: telegramUser.username || null,
        fullName,
        department: 'General',
        position: 'Staff',
      });
    }
    return employee;
  },

  async checkInTelegram(telegramUser, notes = '') {
    const employee = await this.getOrAutoRegisterTelegramEmployee(telegramUser);
    const { date, dateTime, hhmm } = getLocalDateAndDateTime();

    const existing = await HrisRepository.findAttendanceByEmployeeAndDate(employee.id, date);
    if (existing && existing.check_in_time) {
      return {
        alreadyCheckedIn: true,
        employee,
        attendance: existing,
      };
    }

    const workStartTime = (await SettingService.getSetting('work_start_time', '09:00')) || '09:00';
    const status = hhmm > workStartTime ? 'late' : 'present';

    if (existing) {
      // Previously marked as leave/absent, update with check-in via upsert-like behavior
      await HrisRepository.upsertLeaveOrStatus({
        employeeId: employee.id,
        attendanceDate: date,
        status,
        notes: notes || null,
        source: 'telegram',
      });
    } else {
      await HrisRepository.createCheckIn({
        employeeId: employee.id,
        attendanceDate: date,
        checkInTime: dateTime,
        status,
        notes: notes ? notes.trim() : null,
        source: 'telegram',
      });
    }

    const attendance = await HrisRepository.findAttendanceByEmployeeAndDate(employee.id, date);
    return {
      alreadyCheckedIn: false,
      employee,
      attendance,
      workStartTime,
    };
  },

  async getTodayStatusTelegram(telegramUser) {
    const employee = await HrisRepository.findEmployeeByTelegramId(telegramUser.id);
    const { date } = getLocalDateAndDateTime();
    if (!employee) {
      return { date, employee: null, attendance: null };
    }
    const attendance = await HrisRepository.findAttendanceByEmployeeAndDate(employee.id, date);
    return { date, employee, attendance };
  },

  async breakStartTelegram(telegramUser) {
    const employee = await HrisRepository.findEmployeeByTelegramId(telegramUser.id);
    if (!employee) {
      throw new Error('Silakan klik "Hadir" (Check-In) terlebih dahulu sebelum mulai istirahat.');
    }

    const { date, dateTime } = getLocalDateAndDateTime();
    const existing = await HrisRepository.findAttendanceByEmployeeAndDate(employee.id, date);

    if (!existing || !existing.check_in_time) {
      throw new Error('Belum ada data "Hadir" hari ini. Klik "Hadir" terlebih dahulu.');
    }
    if (existing.check_out_time) {
      throw new Error('Anda sudah "Pulang" (Check-Out) hari ini.');
    }
    if (existing.break_start_time) {
      return {
        alreadyStarted: true,
        employee,
        attendance: existing,
      };
    }

    await HrisRepository.updateBreakStart(existing.id, dateTime);
    const updated = await HrisRepository.findAttendanceByEmployeeAndDate(employee.id, date);
    return {
      alreadyStarted: false,
      employee,
      attendance: updated,
    };
  },

  async breakEndTelegram(telegramUser) {
    const employee = await HrisRepository.findEmployeeByTelegramId(telegramUser.id);
    if (!employee) {
      throw new Error('Belum terdaftar. Klik "Hadir" terlebih dahulu.');
    }

    const { date, dateTime } = getLocalDateAndDateTime();
    const existing = await HrisRepository.findAttendanceByEmployeeAndDate(employee.id, date);

    if (!existing || !existing.break_start_time) {
      throw new Error('Belum klik "Istirahat Start" hari ini.');
    }
    if (existing.break_end_time) {
      return {
        alreadyEnded: true,
        employee,
        attendance: existing,
      };
    }

    const startMs = new Date(existing.break_start_time.replace(' ', 'T')).getTime();
    const endMs = new Date(dateTime.replace(' ', 'T')).getTime();
    const breakMinutes = Math.max(0, Math.round((endMs - startMs) / 60000));

    await HrisRepository.updateBreakEnd(existing.id, {
      breakEndTime: dateTime,
      breakMinutes,
    });

    const schedule = await SettingService.getAttendanceSchedule();
    const updated = await HrisRepository.findAttendanceByEmployeeAndDate(employee.id, date);
    return {
      alreadyEnded: false,
      employee,
      attendance: updated,
      exceededBreak: breakMinutes > schedule.breakDurationMinutes,
      allowedBreakMinutes: schedule.breakDurationMinutes,
    };
  },

  async checkOutTelegram(telegramUser, notes = '') {
    const employee = await HrisRepository.findEmployeeByTelegramId(telegramUser.id);
    if (!employee) {
      throw new Error('You are not registered yet. Use /checkin or /register first.');
    }

    const { date, dateTime } = getLocalDateAndDateTime();
    const existing = await HrisRepository.findAttendanceByEmployeeAndDate(employee.id, date);

    if (!existing || !existing.check_in_time) {
      throw new Error('No check-in record found for today. Please /checkin first.');
    }
    if (existing.check_out_time) {
      return {
        alreadyCheckedOut: true,
        employee,
        attendance: existing,
      };
    }

    // If user forgot to click Istirahat End, close break automatically at checkout time
    let breakMinutes = existing.break_minutes || 0;
    if (existing.break_start_time && !existing.break_end_time) {
      const bStartMs = new Date(existing.break_start_time.replace(' ', 'T')).getTime();
      const bEndMs = new Date(dateTime.replace(' ', 'T')).getTime();
      breakMinutes = Math.max(0, Math.round((bEndMs - bStartMs) / 60000));
      await HrisRepository.updateBreakEnd(existing.id, {
        breakEndTime: dateTime,
        breakMinutes,
      });
    }

    const checkInMs = new Date(existing.check_in_time.replace(' ', 'T')).getTime();
    const checkOutMs = new Date(dateTime.replace(' ', 'T')).getTime();
    const netMs = Math.max(0, checkOutMs - checkInMs - breakMinutes * 60000);
    const workHours = Math.max(0, Number((netMs / 3600000).toFixed(2)));

    await HrisRepository.updateCheckOut(existing.id, {
      checkOutTime: dateTime,
      workHours,
      notes: notes ? notes.trim() : null,
    });

    const updated = await HrisRepository.findAttendanceByEmployeeAndDate(employee.id, date);
    return {
      alreadyCheckedOut: false,
      employee,
      attendance: updated,
    };
  },

  async submitLeaveTelegram(telegramUser, leaveType, reason = '') {
    const employee = await this.getOrAutoRegisterTelegramEmployee(telegramUser);
    const normalizedType = (leaveType || '').toLowerCase().trim();
    const map = {
      sick: 'sick',
      sakit: 'sick',
      permit: 'permit',
      izin: 'permit',
      annual: 'annual_leave',
      cuti: 'annual_leave',
      annual_leave: 'annual_leave',
    };

    const status = map[normalizedType];
    if (!status) {
      throw new Error('Leave type must be one of: sick, permit, annual (or sakit, izin, cuti).');
    }

    const { date } = getLocalDateAndDateTime();
    await HrisRepository.upsertLeaveOrStatus({
      employeeId: employee.id,
      attendanceDate: date,
      status,
      notes: reason ? reason.trim() : null,
      source: 'telegram',
    });

    const attendance = await HrisRepository.findAttendanceByEmployeeAndDate(employee.id, date);
    return { employee, attendance };
  },

  async getEmployeeAttendanceHistory(telegramUserId, limit = 7) {
    const employee = await HrisRepository.findEmployeeByTelegramId(telegramUserId);
    if (!employee) return { employee: null, records: [] };
    const records = await HrisRepository.findEmployeeRecentAttendances(employee.id, limit);
    return { employee, records };
  },

  async recordManualAttendance({ employeeId, attendanceDate, status, checkInTime, checkOutTime, notes }) {
    const empId = Number(employeeId);
    if (Number.isNaN(empId)) throw new Error('Please select a valid employee.');
    const date = attendanceDate || getLocalDateAndDateTime().date;

    const existing = await HrisRepository.findAttendanceByEmployeeAndDate(empId, date);
    const formattedIn = checkInTime ? `${date} ${checkInTime}:00` : null;
    const formattedOut = checkOutTime ? `${date} ${checkOutTime}:00` : null;

    let workHours = null;
    if (formattedIn && formattedOut) {
      const diff =
        (new Date(formattedOut.replace(' ', 'T')).getTime() -
          new Date(formattedIn.replace(' ', 'T')).getTime()) /
        3600000;
      workHours = Math.max(0, Number(diff.toFixed(2)));
    }

    if (!existing && formattedIn) {
      const id = await HrisRepository.createCheckIn({
        employeeId: empId,
        attendanceDate: date,
        checkInTime: formattedIn,
        status: status || 'present',
        notes: notes || null,
        source: 'web',
      });
      if (formattedOut) {
        await HrisRepository.updateCheckOut(id, { checkOutTime: formattedOut, workHours, notes: null });
      }
    } else {
      await HrisRepository.upsertLeaveOrStatus({
        employeeId: empId,
        attendanceDate: date,
        status: status || 'present',
        notes: notes || null,
        source: 'web',
      });
      if (existing && formattedOut) {
        await HrisRepository.updateCheckOut(existing.id, {
          checkOutTime: formattedOut,
          workHours,
          notes: null,
        });
      }
    }
  },

  async getAttendances(filters = {}) {
    return HrisRepository.findAttendances(filters);
  },

  async getDailyRecap(date = null) {
    const targetDate = date || getLocalDateAndDateTime().date;
    const [summary, records] = await Promise.all([
      HrisRepository.getDailySummary(targetDate),
      HrisRepository.findAttendances({ date: targetDate, limit: 200 }),
    ]);
    return { date: targetDate, summary, records };
  },

  buildCsv(records) {
    const headers = [
      'Date',
      'Employee Code',
      'Full Name',
      'Department',
      'Position',
      'Check In',
      'Break Start',
      'Break End',
      'Break Min',
      'Check Out',
      'Work Hours',
      'Status',
      'Source',
      'Notes',
    ];

    const escapeCell = (val) => {
      const str = val === null || val === undefined ? '' : String(val);
      return `"${str.replace(/"/g, '""')}"`;
    };

    const lines = [headers.join(',')];
    for (const r of records) {
      lines.push(
        [
          r.attendance_date,
          r.employee_code,
          r.full_name,
          r.department,
          r.position,
          r.check_in_time || '',
          r.break_start_time || '',
          r.break_end_time || '',
          r.break_minutes ?? '',
          r.check_out_time || '',
          r.work_hours ?? '',
          r.status,
          r.source,
          r.notes || '',
        ]
          .map(escapeCell)
          .join(',')
      );
    }
    return lines.join('\r\n');
  },
};
