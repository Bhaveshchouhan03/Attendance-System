const dotenv = require("dotenv");
dotenv.config({ override: true });

const dns = require("dns");
try {
  dns.setServers(["8.8.8.8", "8.8.4.4"]);
} catch (e) {
  console.warn("Could not set custom DNS servers:", e);
}

const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { MongoClient, ObjectId } = require("mongodb");

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || "change-this-secret";
const MONGO_URI = process.env.MONGO_URI || process.env.MONGO_URL;
const MONGO_DB_NAME = process.env.MONGO_DB_NAME || "student_web_page";
const MONGO_TLS_ALLOW_INVALID_CERTS = process.env.MONGO_TLS_ALLOW_INVALID_CERTS === "true";
const MONGO_TLS_ALLOW_INVALID_HOSTNAMES = process.env.MONGO_TLS_ALLOW_INVALID_HOSTNAMES === "true";
const MONGO_TLS_INSECURE = process.env.MONGO_TLS_INSECURE === "true";
const fs = require("fs");
const path = require("path");

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ limit: "10mb", extended: true }));
app.use(cors());

const faceImagesDir = path.join(__dirname, 'face-detection-images');
if (!fs.existsSync(faceImagesDir)) {
  fs.mkdirSync(faceImagesDir, { recursive: true });
}

app.use('/face-detection-images', express.static(faceImagesDir));

const assignmentsDir = path.join(__dirname, 'assignments-files');
if (!fs.existsSync(assignmentsDir)) {
  fs.mkdirSync(assignmentsDir, { recursive: true });
}

app.use('/assignments-files', express.static(assignmentsDir));

const uniTimetableDir = path.join(__dirname, 'uni-timetable-images');
if (!fs.existsSync(uniTimetableDir)) {
  fs.mkdirSync(uniTimetableDir, { recursive: true });
}

app.use('/uni-timetable-images', express.static(uniTimetableDir));

let usersCollection;
let adminsCollection;
let hodsCollection;
let attendanceCollection;
let noticesCollection;
let timetablesCollection;
let assignmentsCollection;
let submissionsCollection;
let mstTimetablesCollection;
let mstMarksCollection;
let uniTimetablesCollection;

function generateToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "1h" });
}

function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

function getEuclideanDistance(descriptor1, descriptor2) {
  if (descriptor1.length !== descriptor2.length) return Infinity;
  let sum = 0;
  for (let i = 0; i < descriptor1.length; i++) {
    sum += Math.pow(descriptor1[i] - descriptor2[i], 2);
  }
  return Math.sqrt(sum);
}

function getHaversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371e3; // Earth's radius in meters
  const phi1 = lat1 * Math.PI / 180;
  const phi2 = lat2 * Math.PI / 180;
  const deltaPhi = (lat2 - lat1) * Math.PI / 180;
  const deltaLambda = (lon2 - lon1) * Math.PI / 180;

  const a = Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
            Math.cos(phi1) * Math.cos(phi2) *
            Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c; // distance in meters
}

function parseTimeStringToMinutes(timeStr) {
  const match = timeStr.trim().match(/^(\d+):(\d+)\s*(AM|PM)$/i);
  if (!match) return null;
  let hours = parseInt(match[1], 10);
  const minutes = parseInt(match[2], 10);
  const ampm = match[3].toUpperCase();
  
  if (ampm === "PM" && hours < 12) {
    hours += 12;
  } else if (ampm === "AM" && hours === 12) {
    hours = 0;
  }
  return hours * 60 + minutes;
}

async function autoMarkAbsents(username, semester, branch, offsetMinutes) {
  if (!attendanceCollection || !timetablesCollection) return;
  if (!branch || typeof branch !== 'string') {
    branch = 'CSE';
  }
  
  const offset = offsetMinutes !== undefined ? Number(offsetMinutes) : null;
  const today = new Date();
  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  
  // Fetch timetable slots for this student
  const slots = await timetablesCollection.find({
    semester: Number(semester),
    branch: branch.toUpperCase()
  }).toArray();
  
  if (slots.length === 0) return;
  
  // Go back 7 days (including today)
  for (let i = 0; i < 7; i++) {
    let d;
    if (offset !== null) {
      d = new Date(Date.now() - (offset * 60 * 1000) - (i * 24 * 60 * 60 * 1000));
    } else {
      d = new Date();
      d.setDate(today.getDate() - i);
    }
    
    let yyyy, mm, dd, dayIndex;
    if (offset !== null) {
      yyyy = d.getUTCFullYear();
      mm = String(d.getUTCMonth() + 1).padStart(2, '0');
      dd = String(d.getUTCDate()).padStart(2, '0');
      dayIndex = d.getUTCDay();
    } else {
      yyyy = d.getFullYear();
      mm = String(d.getMonth() + 1).padStart(2, '0');
      dd = String(d.getDate()).padStart(2, '0');
      dayIndex = d.getDay();
    }
    const dateStr = `${yyyy}-${mm}-${dd}`;
    const weekdayName = weekdays[dayIndex];
    
    // Get slots for this weekday
    const daySlots = slots.filter(s => s.day === weekdayName);
    
    for (const slot of daySlots) {
      // Check if slot is in the past
      let isPast = false;
      if (i > 0) {
        isPast = true;
      } else {
        const timeParts = slot.time.split("-");
        if (timeParts.length === 2) {
          const endMin = parseTimeStringToMinutes(timeParts[1]);
          let currentMin;
          if (offset !== null) {
            const nowLocalDate = new Date(Date.now() - (offset * 60 * 1000));
            currentMin = nowLocalDate.getUTCHours() * 60 + nowLocalDate.getUTCMinutes();
          } else {
            currentMin = today.getHours() * 60 + today.getMinutes();
          }
          if (endMin !== null && currentMin > endMin) {
            isPast = true;
          }
        }
      }
      
      if (isPast) {
        const record = await attendanceCollection.findOne({
          username,
          date: dateStr,
          slotId: slot._id.toString()
        });
        
        if (!record) {
          try {
            await attendanceCollection.insertOne({
              username,
              date: dateStr,
              slotId: slot._id.toString(),
              subject: slot.subject,
              time: slot.time,
              status: "Absent",
              updatedAt: new Date()
            });
          } catch (err) {
            console.error(`Failed to insert auto-absent record for date ${dateStr}, slot ${slot._id}:`, err.message);
          }
        }
      }
    }
  }
}

app.post("/register", async (req, res) => {
  const { username, email, password } = req.body;

  if (!username || !email || !password) {
    return res.status(400).json({ message: "username, email, and password are required" });
  }

  if (!usersCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const existingUser = await usersCollection.findOne({ username });
    if (existingUser) {
      return res.status(409).json({ message: "User already exists" });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    await usersCollection.insertOne({ username, email, passwordHash, createdAt: new Date() });

    const token = generateToken({ username, email });
    return res.status(201).json({ message: "User registered successfully", token });
  } catch (error) {
    console.error("Register error:", error);
    return res.status(500).json({ message: "Registration failed" });
  }
});

app.post("/login", async (req, res) => {
  const { username, password, role } = req.body;

  if (!username || !password || !role) {
    return res.status(400).json({ message: "username, password, and role are required" });
  }

  if (!usersCollection || !adminsCollection || !hodsCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    let user = null;

    if (role === 'hod') {
      // HOD can login with HOD credentials only
      user = await hodsCollection.findOne({ username });
      if (!user) {
        return res.status(401).json({ message: "Invalid HOD ID or password" });
      }
    } else if (role === 'admin') {
      // Admin can login with admin credentials only
      user = await adminsCollection.findOne({ adminId: username });
      if (!user) {
        return res.status(401).json({ message: "Invalid Admin ID or password" });
      }
    } else if (role === 'student') {
      // Student can login with student credentials only
      user = await usersCollection.findOne({ enrollmentId: username });
      if (!user) {
        return res.status(401).json({ message: "Invalid Enrollment ID or password" });
      }
    } else {
      return res.status(400).json({ message: "Invalid role specified" });
    }

    const isValid = await bcrypt.compare(password, user.passwordHash);
    if (!isValid) {
      return res.status(401).json({ message: "Invalid ID or password" });
    }

    const finalRole = user.role === 'hod' ? role : (user.role || role);

    const token = generateToken({ username: user.username, email: user.email || user.username });
    return res.json({ token, role: finalRole, name: user.name });
  } catch (error) {
    console.error("Login error:", error);
    return res.status(500).json({ message: "Login failed" });
  }
});

app.post("/verify-token", (req, res) => {
  const { token } = req.body;

  if (!token) {
    return res.status(400).json({ message: "token is required" });
  }

  try {
    const payload = verifyToken(token);
    return res.json({ valid: true, payload });
  } catch (error) {
    return res.status(401).json({ valid: false, message: "Invalid or expired token" });
  }
});

app.get("/debug/users", async (req, res) => {
  if (!usersCollection) {
    return res.status(500).json({ connected: false, message: "Database not connected" });
  }

  try {
    const users = await usersCollection.find({}, { projection: { passwordHash: 0 } }).toArray();
    return res.json({ connected: true, count: users.length, users });
  } catch (error) {
    console.error("Debug users error:", error);
    return res.status(500).json({ connected: false, message: "Failed to fetch users" });
  }
});

// Middleware to authenticate JWT token
function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ message: "No token provided" });
  }

  const token = authHeader.split(" ")[1];
  try {
    const payload = verifyToken(token);
    req.user = payload; // Contains username and email
    next();
  } catch (error) {
    return res.status(401).json({ message: "Invalid or expired token" });
  }
}

// POST: Save or update attendance for a specific date or timetable slot
app.post("/api/attendance", authMiddleware, async (req, res) => {
  const { date, status, slotId, subject, time, latitude, longitude } = req.body;
  const username = req.user.username; // This is the user's email/username

  if (!date || !status) {
    return res.status(400).json({ message: "date and status are required" });
  }

  if (!['Present', 'Absent'].includes(status)) {
    return res.status(400).json({ message: "status must be 'Present' or 'Absent'" });
  }

  if (!attendanceCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  // Geofence campus presence check for present marks
  if (status === 'Present') {
    const campusLat = parseFloat(process.env.CAMPUS_LAT || "28.6139");
    const campusLon = parseFloat(process.env.CAMPUS_LON || "77.2090");
    const campusRadius = parseFloat(process.env.CAMPUS_RADIUS_METERS || "100");

    if (latitude === undefined || longitude === undefined) {
      return res.status(400).json({ message: "GPS coordinates are required to verify campus presence." });
    }

    const distance = getHaversineDistance(
      parseFloat(latitude),
      parseFloat(longitude),
      campusLat,
      campusLon
    );

    if (distance > campusRadius) {
      return res.status(400).json({ 
        message: `Off-Campus Check-in Denied: You are ${Math.round(distance)} meters away from the campus center.` 
      });
    }
  }

  try {
    let filter, update;
    if (slotId) {
      // Enforce that student can only mark attendance during the active lecture time slot
      const today = new Date();
      const timeParts = time.split("-");
      if (timeParts.length === 2) {
        const startMin = parseTimeStringToMinutes(timeParts[0]);
        const endMin = parseTimeStringToMinutes(timeParts[1]);
        
        let currentMin;
        const offsetHeader = req.headers['x-timezone-offset'];
        if (offsetHeader !== undefined) {
          const offset = parseInt(offsetHeader, 10);
          const nowLocalDate = new Date(Date.now() - (offset * 60 * 1000));
          currentMin = nowLocalDate.getUTCHours() * 60 + nowLocalDate.getUTCMinutes();
        } else {
          currentMin = today.getHours() * 60 + today.getMinutes();
        }
        
        if (startMin !== null && endMin !== null && (currentMin < startMin || currentMin > endMin)) {
          return res.status(400).json({ message: "You can only mark attendance during the active lecture time slot." });
        }
      }

      filter = { username, date, slotId };
      update = {
        $set: {
          username,
          date,
          slotId,
          subject,
          time,
          status,
          markedVia: "manual",
          updatedAt: new Date()
        }
      };
    } else {
      filter = { username, date };
      update = {
        $set: {
          username,
          date,
          status,
          markedVia: "manual",
          updatedAt: new Date()
        }
      };
    }

    const options = { upsert: true };
    await attendanceCollection.updateOne(filter, update, options);

    return res.status(200).json({ message: "Attendance saved successfully", date, status });
  } catch (error) {
    console.error("Save attendance error:", error);
    return res.status(500).json({ message: "Failed to save attendance" });
  }
});

// POST: Match face scan descriptor and mark attendance as Present for the active running lecture
app.post("/api/attendance/face-scan", authMiddleware, async (req, res) => {
  const username = req.user.username;
  const { descriptor, latitude, longitude } = req.body;

  if (!descriptor || !Array.isArray(descriptor) || descriptor.length !== 128) {
    return res.status(400).json({ message: "Invalid descriptor array. Must contain 128 features." });
  }

  const campusLat = parseFloat(process.env.CAMPUS_LAT || "28.6139");
  const campusLon = parseFloat(process.env.CAMPUS_LON || "77.2090");
  const campusRadius = parseFloat(process.env.CAMPUS_RADIUS_METERS || "100");

  if (latitude === undefined || longitude === undefined) {
    return res.status(400).json({ message: "GPS coordinates are required to verify campus presence." });
  }

  const distance = getHaversineDistance(
    parseFloat(latitude),
    parseFloat(longitude),
    campusLat,
    campusLon
  );

  if (distance > campusRadius) {
    return res.status(400).json({ 
      message: `Off-Campus Check-in Denied: You are ${Math.round(distance)} meters away from the campus center.` 
    });
  }

  if (!usersCollection || !attendanceCollection || !timetablesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const user = await usersCollection.findOne({ username });
    if (!user) {
      return res.status(404).json({ message: "Student account not found." });
    }

    if (!user.faceDescriptor) {
      return res.status(400).json({ message: "Face biometric is not registered. Please register your face first." });
    }

    // Find the current running class slot
    const today = new Date();
    const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    
    let weekdayName, currentMin, dateStr;
    const offsetHeader = req.headers['x-timezone-offset'];
    if (offsetHeader !== undefined) {
      const offset = parseInt(offsetHeader, 10);
      const nowLocalDate = new Date(Date.now() - (offset * 60 * 1000));
      weekdayName = weekdays[nowLocalDate.getUTCDay()];
      currentMin = nowLocalDate.getUTCHours() * 60 + nowLocalDate.getUTCMinutes();
      
      const yyyy = nowLocalDate.getUTCFullYear();
      const mm = String(nowLocalDate.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(nowLocalDate.getUTCDate()).padStart(2, '0');
      dateStr = `${yyyy}-${mm}-${dd}`;
    } else {
      weekdayName = weekdays[today.getDay()];
      currentMin = today.getHours() * 60 + today.getMinutes();
      
      const yyyy = today.getFullYear();
      const mm = String(today.getMonth() + 1).padStart(2, '0');
      const dd = String(today.getDate()).padStart(2, '0');
      dateStr = `${yyyy}-${mm}-${dd}`;
    }

    const branchUpper = (user.branch || 'CSE').trim().toUpperCase();
    const slots = await timetablesCollection.find({
      semester: Number(user.semester || 1),
      branch: branchUpper,
      day: weekdayName
    }).toArray();

    let activeSlot = null;
    for (const slot of slots) {
      const timeParts = slot.time.split("-");
      if (timeParts.length === 2) {
        const startMin = parseTimeStringToMinutes(timeParts[0]);
        const endMin = parseTimeStringToMinutes(timeParts[1]);
        if (startMin !== null && endMin !== null && currentMin >= startMin && currentMin <= endMin) {
          activeSlot = slot;
          break;
        }
      }
    }

    if (!activeSlot) {
      return res.status(400).json({ message: "No active lecture is scheduled at this time. You can only mark attendance during an active lecture." });
    }

    // Calculate distance between scanned descriptor and registered descriptor
    const distance = getEuclideanDistance(descriptor, user.faceDescriptor);
    const matchThreshold = 0.6;

    if (distance > matchThreshold) {
      return res.status(401).json({ message: "Face verification failed. Face does not match registered profile." });
    }

    // Match success! Mark attendance as Present for today's date and this slot

    const filter = { username, date: dateStr, slotId: activeSlot._id.toString() };
    const update = {
      $set: {
        username,
        date: dateStr,
        slotId: activeSlot._id.toString(),
        subject: activeSlot.subject,
        time: activeSlot.time,
        status: "Present",
        markedVia: "face",
        updatedAt: new Date()
      }
    };
    const options = { upsert: true };
    await attendanceCollection.updateOne(filter, update, options);

    return res.json({ 
      message: `Face verified! Attendance marked as Present for ${activeSlot.subject} successfully.`, 
      date: dateStr, 
      status: "Present" 
    });
  } catch (error) {
    console.error("Face scan attendance error:", error);
    return res.status(500).json({ message: "Failed to process face verification attendance" });
  }
});

// GET: Fetch all attendance records for the logged-in student (with auto absent check)
app.get("/api/attendance", authMiddleware, async (req, res) => {
  const username = req.user.username;

  if (!attendanceCollection || !usersCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    // Auto-mark missed lectures in the last 7 days as Absent
    const user = await usersCollection.findOne({ username });
    if (user) {
      const offsetHeader = req.headers['x-timezone-offset'];
      const timezoneOffset = offsetHeader !== undefined ? parseInt(offsetHeader, 10) : undefined;
      await autoMarkAbsents(username, user.semester || 1, user.branch || 'CSE', timezoneOffset);
    }

    const records = await attendanceCollection.find({ username }).sort({ date: -1 }).toArray();
    return res.json(records);
  } catch (error) {
    console.error("Fetch attendance error:", error);
    return res.status(500).json({ message: "Failed to fetch attendance history" });
  }
});

// GET: Fetch student profile details for the logged-in student
app.get("/api/student/profile", authMiddleware, async (req, res) => {
  const username = req.user.username;

  if (!usersCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const user = await usersCollection.findOne({ username });
    if (!user) {
      return res.status(404).json({ message: "Student profile not found" });
    }

    return res.json({
      name: user.name || username.split('@')[0],
      enrollmentId: user.enrollmentId || 'STU-UNKNOWN',
      email: user.email || username,
      semester: user.semester || 1,
      branch: user.branch || 'N/A',
      faceRegistered: !!user.faceDescriptor,
      faceImagePath: user.faceImagePath || null
    });
  } catch (error) {
    console.error("Fetch student profile error:", error);
    return res.status(500).json({ message: "Failed to fetch profile" });
  }
});

// POST: Register/save face descriptor and webcam image for the logged-in student
app.post("/api/student/register-face", authMiddleware, async (req, res) => {
  const username = req.user.username;
  const { descriptor, image } = req.body;

  if (!descriptor || !Array.isArray(descriptor) || descriptor.length !== 128) {
    return res.status(400).json({ message: "Invalid descriptor array. Must contain 128 numerical features." });
  }

  if (!image) {
    return res.status(400).json({ message: "Image data is required." });
  }

  if (!usersCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    // 1. Decode base64 image and save as file
    const base64Data = image.replace(/^data:image\/\w+;base64,/, "");
    const buffer = Buffer.from(base64Data, 'base64');
    
    // Generate safe filename based on email username prefix
    const namePrefix = username.split('@')[0].replace(/[^a-zA-Z0-9]/g, '_');
    const filename = `${namePrefix}_${Date.now()}.jpg`;
    
    const faceImagesDir = path.join(__dirname, 'face-detection-images');
    const filePath = path.join(faceImagesDir, filename);
    
    fs.writeFileSync(filePath, buffer);
    const dbImagePath = `/face-detection-images/${filename}`;

    // 2. Update user profile details in database
    const filter = { username };
    const update = {
      $set: {
        faceDescriptor: descriptor,
        faceImagePath: dbImagePath,
        faceRegistered: true,
        faceRegisteredAt: new Date()
      }
    };
    const result = await usersCollection.updateOne(filter, update);

    if (result.matchedCount === 0) {
      return res.status(404).json({ message: "Student account not found." });
    }

    return res.json({ 
      message: "Face registration details saved successfully", 
      faceImagePath: dbImagePath 
    });
  } catch (error) {
    console.error("Register face error:", error);
    return res.status(500).json({ message: "Failed to save face registration data" });
  }
});


// GET: Fetch all students and their calculated attendance percentages (lecture-wise)
app.get("/api/admin/students-attendance", authMiddleware, async (req, res) => {
  if (!usersCollection || !attendanceCollection || !timetablesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  const selectedDate = req.query.date;

  try {
    const admin = await adminsCollection.findOne({ adminId: req.user.username });
    const isSuperAdmin = !admin || admin.name.toLowerCase() === "admin";

    const studentFilter = { role: "student" };
    if (!isSuperAdmin && admin) {
      if (admin.semester) {
        studentFilter.semester = Number(admin.semester);
      }
      if (admin.branch) {
        studentFilter.branch = admin.branch.toUpperCase();
      }
    }
    const students = await usersCollection.find(studentFilter).toArray();
    
    // Determine the weekday for selectedDate
    const dateObj = new Date(selectedDate);
    const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const weekdayName = weekdays[dateObj.getDay()];
    
    const today = new Date();
    const currentMin = today.getHours() * 60 + today.getMinutes();
    
    // Check if the selectedDate is today
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    const todayDateStr = `${yyyy}-${mm}-${dd}`;
    const isSelectedDateToday = (selectedDate === todayDateStr);
    
    // Compare date-only to check if selectedDate is in the past
    const selectedDateMidnight = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
    const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const isSelectedDatePast = (selectedDateMidnight < todayMidnight);

    const result = [];
    for (const student of students) {
      const username = student.username; // this is the email
      
      // Calculate overall percentage
      const allRecords = await attendanceCollection.find({ username }).toArray();
      let percentage = 100;
      if (allRecords.length > 0) {
        const presents = allRecords.filter(r => r.status === 'Present').length;
        percentage = Math.round((presents / allRecords.length) * 100);
      }

      // Fetch HOD-defined slots for this student's semester/branch for this day of week
      const normalizedBranch = (student.branch || 'CSE').trim().toUpperCase();
      
      const slotFilter = {
        semester: Number(student.semester || 1),
        branch: normalizedBranch,
        day: weekdayName
      };
      if (!isSuperAdmin) {
        if (admin && admin.semester) {
          slotFilter.semester = Number(admin.semester);
        }
        if (admin && admin.branch) {
          slotFilter.branch = admin.branch.toUpperCase();
        }
        if (admin && admin.subject) {
          slotFilter.subject = { $regex: new RegExp("^\\s*" + admin.subject.trim() + "\\s*$", "i") };
        } else if (admin && admin.name) {
          slotFilter.teacher = { $regex: new RegExp("^\\s*" + admin.name.trim() + "\\s*$", "i") };
        }
      }
      
      const slots = await timetablesCollection.find(slotFilter).toArray();
      
      const studentRecordsForDate = allRecords.filter(r => r.date === selectedDate);
      
      const prefix = username.split('@')[0];
      const fallbackName = prefix
        .split(/[._-]/)
        .map(word => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');
      const studentName = student.name || fallbackName;
      const enrollmentId = student.enrollmentId || 'STU-' + prefix.toUpperCase().slice(0, 8);

      if (slots.length > 0) {
        for (const slot of slots) {
          const record = studentRecordsForDate.find(r => r.slotId === slot._id.toString());
          
          let status = "Not Marked";
          if (record) {
            status = record.status;
          } else {
            let isSlotPast = false;
            if (isSelectedDatePast) {
              isSlotPast = true;
            } else if (isSelectedDateToday) {
              const timeParts = slot.time.split("-");
              if (timeParts.length === 2) {
                const endMin = parseTimeStringToMinutes(timeParts[1]);
                if (endMin !== null && currentMin > endMin) {
                  isSlotPast = true;
                }
              }
            }
            
            if (isSlotPast) {
              status = "Absent";
            }
          }
          
          result.push({
            studentId: student._id.toString(),
            name: studentName,
            email: username,
            enrollmentId: enrollmentId,
            semester: student.semester || 1,
            branch: student.branch || 'CSE',
            subject: slot.subject,
            time: slot.time,
            status: status,
            attendance: percentage
          });
        }
      }
      
      // Include generic records (no slotId) if they exist (only for super admin)
      const genericRecords = isSuperAdmin ? studentRecordsForDate.filter(r => !r.slotId) : [];
      for (const record of genericRecords) {
        result.push({
          studentId: student._id.toString(),
          name: studentName,
          email: username,
          enrollmentId: enrollmentId,
          semester: student.semester || 1,
          branch: student.branch || 'CSE',
          subject: record.subject || "General Attendance",
          time: record.time || "N/A",
          status: record.status,
          attendance: percentage
        });
      }

      // If no slots are scheduled for today, and no attendance is marked (only for super admin)
      if (isSuperAdmin && slots.length === 0 && genericRecords.length === 0) {
        result.push({
          studentId: student._id.toString(),
          name: studentName,
          email: username,
          enrollmentId: enrollmentId,
          semester: student.semester || 1,
          branch: student.branch || 'CSE',
          subject: "No Scheduled Lectures",
          time: "N/A",
          status: "Not Marked",
          attendance: percentage
        });
      }
    }

    return res.json(result);
  } catch (error) {
    console.error("Admin fetch students attendance error:", error);
    return res.status(500).json({ message: "Failed to fetch student attendance data" });
  }
});

// POST: Save or update attendance for a specific student and date by the admin
app.post("/api/admin/attendance", async (req, res) => {
  const { username, date, status } = req.body;

  if (!username || !date || !status) {
    return res.status(400).json({ message: "username, date, and status are required" });
  }

  if (!['Present', 'Absent'].includes(status)) {
    return res.status(400).json({ message: "status must be 'Present' or 'Absent'" });
  }

  if (!attendanceCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const filter = { username, date };
    const update = {
      $set: {
        username,
        date,
        status,
        updatedAt: new Date()
      }
    };
    const options = { upsert: true };
    await attendanceCollection.updateOne(filter, update, options);

    return res.json({ message: "Attendance updated successfully", username, date, status });
  } catch (error) {
    console.error("Admin save attendance error:", error);
    return res.status(500).json({ message: "Failed to save attendance" });
  }
});

// POST: Add/Register a new student by the admin
app.post("/api/admin/register-student", async (req, res) => {
  const { name, email, enrollmentId, semester, branch, password } = req.body;

  if (!email || !name || !enrollmentId || !password) {
    return res.status(400).json({ message: "Name, Email, Enrollment ID, and Password are required" });
  }

  if (!usersCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const existingUser = await usersCollection.findOne({
      $or: [
        { username: email },
        { enrollmentId: enrollmentId }
      ]
    });
    if (existingUser) {
      return res.status(409).json({ message: "Student with this email or Enrollment ID already exists" });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    
    await usersCollection.insertOne({
      username: email,
      email: email,
      name,
      enrollmentId,
      semester: Number(semester),
      branch,
      role: "student",
      passwordHash,
      createdAt: new Date()
    });

    return res.status(201).json({ message: "Student registered successfully" });
  } catch (error) {
    console.error("Admin register student error:", error);
    return res.status(500).json({ message: "Failed to register student" });
  }
});

// DELETE: Remove a student and delete their attendance history
app.delete("/api/admin/student/:id", async (req, res) => {
  const { id } = req.params;

  if (!usersCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const user = await usersCollection.findOne({ _id: new ObjectId(id) });
    if (!user) {
      return res.status(404).json({ message: "Student not found" });
    }

    await usersCollection.deleteOne({ _id: new ObjectId(id) });
    
    if (attendanceCollection) {
      await attendanceCollection.deleteMany({ username: user.username });
    }

    return res.json({ message: "Student removed successfully" });
  } catch (error) {
    console.error("Admin delete student error:", error);
    return res.status(500).json({ message: "Failed to delete student" });
  }
});

// GET: Fetch all notices (optionally filtered by semester and branch)
app.get("/api/notices", async (req, res) => {
  if (!noticesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  const { semester, branch } = req.query;

  try {
    let query = {};
    if (semester && branch) {
      query = {
        $and: [
          {
            $or: [
              { semester: { $exists: false } },
              { semester: "All" },
              { semester: Number(semester) },
              { semester: String(semester) }
            ]
          },
          {
            $or: [
              { branch: { $exists: false } },
              { branch: "All" },
              { branch: branch.trim().toUpperCase() }
            ]
          }
        ]
      };
    }
    const notices = await noticesCollection.find(query).sort({ uploadedAt: -1 }).toArray();
    return res.json(notices);
  } catch (error) {
    console.error("Fetch notices error:", error);
    return res.status(500).json({ message: "Failed to fetch notices" });
  }
});

// POST: Add a new notice by the admin (optionally targeted)
app.post("/api/admin/notice", async (req, res) => {
  const { title, content, semester, branch } = req.body;

  if (!title || !content) {
    return res.status(400).json({ message: "title and content are required" });
  }

  if (!noticesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const notice = {
      title,
      content,
      semester: semester || "All",
      branch: branch ? branch.trim().toUpperCase() : "All",
      uploadedBy: "Admin",
      uploadedAt: new Date().toISOString().split("T")[0]
    };
    const result = await noticesCollection.insertOne(notice);
    
    return res.status(201).json({
      message: "Notice uploaded successfully",
      notice: { id: result.insertedId.toString(), ...notice }
    });
  } catch (error) {
    console.error("Admin add notice error:", error);
    return res.status(500).json({ message: "Failed to upload notice" });
  }
});

// POST: Add a new notice by the HOD (optionally targeted)
app.post("/api/hod/notice", authMiddleware, async (req, res) => {
  const { title, content, semester, branch } = req.body;

  if (!title || !content) {
    return res.status(400).json({ message: "title and content are required" });
  }

  if (!noticesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const notice = {
      title,
      content,
      semester: semester || "All",
      branch: branch ? branch.trim().toUpperCase() : "All",
      uploadedBy: req.user.username || "HOD",
      uploadedAt: new Date().toISOString().split("T")[0]
    };
    const result = await noticesCollection.insertOne(notice);
    
    return res.status(201).json({
      message: "Notice uploaded successfully",
      notice: { id: result.insertedId.toString(), ...notice }
    });
  } catch (error) {
    console.error("HOD add notice error:", error);
    return res.status(500).json({ message: "Failed to upload notice" });
  }
});

// DELETE: Remove notice by HOD
app.delete("/api/hod/notice/:id", authMiddleware, async (req, res) => {
  const { id } = req.params;

  if (!noticesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    await noticesCollection.deleteOne({ _id: new ObjectId(id) });
    return res.json({ message: "Notice deleted successfully" });
  } catch (error) {
    console.error("HOD delete notice error:", error);
    return res.status(500).json({ message: "Failed to delete notice" });
  }
});

// DELETE: Remove a notice by ID
app.delete("/api/admin/notice/:id", async (req, res) => {
  const { id } = req.params;

  if (!noticesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    await noticesCollection.deleteOne({ _id: new ObjectId(id) });
    return res.json({ message: "Notice deleted successfully" });
  } catch (error) {
    console.error("Admin delete notice error:", error);
    return res.status(500).json({ message: "Failed to delete notice" });
  }
});

// POST: Register a new admin by the HOD
app.post("/api/hod/register-admin", async (req, res) => {
  const { name, adminId, password, subject, semester, branch } = req.body;

  if (!name || !adminId || !password || !subject || !semester || !branch) {
    return res.status(400).json({ message: "Name, Admin ID, Password, Subject, Semester, and Branch are required" });
  }

  if (!adminsCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const existingUser = await adminsCollection.findOne({ adminId });
    if (existingUser) {
      return res.status(409).json({ message: "Admin with this Admin ID already exists" });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    
    await adminsCollection.insertOne({
      username: adminId,
      name,
      adminId,
      role: "admin",
      subject,
      semester: Number(semester),
      branch: branch.toUpperCase(),
      passwordHash,
      createdAt: new Date()
    });

    return res.status(201).json({ message: "Admin registered successfully" });
  } catch (error) {
    console.error("HOD register admin error:", error);
    return res.status(500).json({ message: "Failed to register admin" });
  }
});

// GET: Fetch all admins
app.get("/api/hod/admins", async (req, res) => {
  if (!adminsCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const admins = await adminsCollection.find({}).sort({ createdAt: -1 }).toArray();
    return res.json(admins);
  } catch (error) {
    console.error("HOD fetch admins error:", error);
    return res.status(500).json({ message: "Failed to fetch admins" });
  }
});

// DELETE: Delete an admin account
app.delete("/api/hod/admin/:id", async (req, res) => {
  const { id } = req.params;

  if (!adminsCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    await adminsCollection.deleteOne({ _id: new ObjectId(id) });
    return res.json({ message: "Admin removed successfully" });
  } catch (error) {
    console.error("HOD delete admin error:", error);
    return res.status(500).json({ message: "Failed to delete admin" });
  }
});

// POST: Add a new class slot to the timetable
app.post("/api/admin/timetable", async (req, res) => {
  const { semester, branch, day, subject, teacher, roomNumber, time } = req.body;

  if (!semester || !branch || !day || !subject || !teacher || !roomNumber || !time) {
    return res.status(400).json({ message: "All fields are required: semester, branch, day, subject, teacher, roomNumber, time." });
  }

  if (!timetablesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const entry = {
      semester: Number(semester),
      branch: branch.toUpperCase(),
      day,
      subject,
      teacher,
      roomNumber,
      time,
      createdAt: new Date()
    };
    
    await timetablesCollection.insertOne(entry);
    return res.status(201).json({ message: "Timetable slot added successfully", slot: entry });
  } catch (error) {
    console.error("Add timetable slot error:", error);
    return res.status(500).json({ message: "Failed to add timetable slot" });
  }
});

// GET: Fetch timetable slots for a semester and branch
app.get("/api/timetable", async (req, res) => {
  const { semester, branch } = req.query;

  if (!semester || !branch) {
    return res.status(400).json({ message: "semester and branch query parameters are required" });
  }

  if (!timetablesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const slots = await timetablesCollection.find({
      semester: Number(semester),
      branch: branch.toUpperCase()
    }).toArray();
    
    return res.json(slots);
  } catch (error) {
    console.error("Fetch timetable slots error:", error);
    return res.status(500).json({ message: "Failed to fetch timetable schedule" });
  }
});

// DELETE: Remove a class slot by ID
app.delete("/api/admin/timetable/:id", async (req, res) => {
  const { id } = req.params;

  if (!timetablesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const result = await timetablesCollection.deleteOne({ _id: new ObjectId(id) });
    if (result.deletedCount === 0) {
      return res.status(404).json({ message: "Timetable slot not found" });
    }
    return res.json({ message: "Timetable slot removed successfully" });
  } catch (error) {
    console.error("Delete timetable slot error:", error);
    return res.status(500).json({ message: "Failed to delete timetable slot" });
  }
});

// GET: Fetch timetable slots for the logged-in teacher
app.get("/api/admin/my-timetable", authMiddleware, async (req, res) => {
  if (!timetablesCollection || !adminsCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const admin = await adminsCollection.findOne({ adminId: req.user.username });
    if (!admin) {
      return res.status(404).json({ message: "Admin account not found" });
    }

    const isSuperAdmin = admin.name.toLowerCase() === "admin";
    
    let query = {};
    if (!isSuperAdmin) {
      const matchCriteria = [];
      
      // Match by teacher name string
      matchCriteria.push({ teacher: { $regex: new RegExp("^\\s*" + admin.name.trim() + "\\s*$", "i") } });
      
      // Match by assigned subject + semester + branch (if HOD defined them)
      const propMatch = {};
      if (admin.subject) {
        propMatch.subject = { $regex: new RegExp("^\\s*" + admin.subject.trim() + "\\s*$", "i") };
      }
      if (admin.semester) {
        propMatch.semester = Number(admin.semester);
      }
      if (admin.branch) {
        propMatch.branch = admin.branch.toUpperCase();
      }
      
      if (Object.keys(propMatch).length > 0) {
        matchCriteria.push(propMatch);
      }
      
      query = { $or: matchCriteria };
    }

    const slots = await timetablesCollection.find(query).toArray();
    return res.json(slots);
  } catch (error) {
    console.error("Fetch teacher timetable error:", error);
    return res.status(500).json({ message: "Failed to fetch timetable schedule" });
  }
});

// POST: Upload a new assignment
app.post("/api/admin/assignment", authMiddleware, async (req, res) => {
  const { title, description, semester, branch, subject, fileName, fileData } = req.body;

  if (!title || !description || !semester || !branch || !subject || !fileName || !fileData) {
    return res.status(400).json({ message: "All fields are required: title, description, semester, branch, subject, fileName, fileData." });
  }

  if (!assignmentsCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    // Save base64 file to disk
    const base64Data = fileData.replace(/^data:.*?;base64,/, "");
    const buffer = Buffer.from(base64Data, 'base64');
    
    const uniqueFileName = `${Date.now()}_${fileName.replace(/[^a-zA-Z0-9.-]/g, '_')}`;
    const filePath = path.join(assignmentsDir, uniqueFileName);
    
    fs.writeFileSync(filePath, buffer);
    const dbFilePath = `/assignments-files/${uniqueFileName}`;

    const assignment = {
      title,
      description,
      semester: Number(semester),
      branch: branch.toUpperCase(),
      subject,
      fileName,
      filePath: dbFilePath,
      uploadedBy: req.user.username,
      uploadedAt: new Date().toISOString()
    };

    const result = await assignmentsCollection.insertOne(assignment);
    return res.status(201).json({ message: "Assignment uploaded successfully", assignmentId: result.insertedId });
  } catch (error) {
    console.error("Upload assignment error:", error);
    return res.status(500).json({ message: "Failed to upload assignment" });
  }
});

// GET: Fetch assignments uploaded by the logged-in admin
app.get("/api/admin/assignments", authMiddleware, async (req, res) => {
  if (!assignmentsCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const isSuperAdmin = req.user.username.toLowerCase() === "admin";
    const query = isSuperAdmin ? {} : { uploadedBy: req.user.username };
    const list = await assignmentsCollection.find(query).sort({ uploadedAt: -1 }).toArray();
    return res.json(list);
  } catch (error) {
    console.error("Fetch admin assignments error:", error);
    return res.status(500).json({ message: "Failed to fetch assignments" });
  }
});

// DELETE: Delete an assignment by ID
app.delete("/api/admin/assignment/:id", authMiddleware, async (req, res) => {
  const { id } = req.params;

  if (!assignmentsCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const assignment = await assignmentsCollection.findOne({ _id: new ObjectId(id) });
    if (!assignment) {
      return res.status(404).json({ message: "Assignment not found" });
    }

    // Delete the file from disk if it exists
    if (assignment.filePath) {
      const fileFullPath = path.join(__dirname, assignment.filePath);
      if (fs.existsSync(fileFullPath)) {
        try {
          fs.unlinkSync(fileFullPath);
        } catch (err) {
          console.warn("Could not delete file from disk:", err.message);
        }
      }
    }

    await assignmentsCollection.deleteOne({ _id: new ObjectId(id) });
    return res.json({ message: "Assignment deleted successfully" });
  } catch (error) {
    console.error("Delete assignment error:", error);
    return res.status(500).json({ message: "Failed to delete assignment" });
  }
});

// GET: Fetch assignments matching the student's semester and branch
app.get("/api/student/assignments", authMiddleware, async (req, res) => {
  if (!assignmentsCollection || !usersCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const student = await usersCollection.findOne({ username: req.user.username });
    if (!student) {
      return res.status(404).json({ message: "Student not found" });
    }

    const sem = Number(student.semester || 1);
    const branchUpper = (student.branch || 'CSE').trim().toUpperCase();
    
    // Normalize student's branch code to match assignments branch
    let normalizedBranch = branchUpper;
    if (branchUpper.includes('COMPUTER') || branchUpper.includes('CSE')) {
      normalizedBranch = 'CSE';
    } else if (branchUpper.includes('INFORMATION') || branchUpper.includes('IT')) {
      normalizedBranch = 'IT';
    } else if (branchUpper.includes('MECHANICAL') || branchUpper.includes('ME')) {
      normalizedBranch = 'ME';
    } else if (branchUpper.includes('ELECTRONICS') || branchUpper.includes('ECE')) {
      normalizedBranch = 'ECE';
    } else if (branchUpper.includes('CIVIL') || branchUpper.includes('CE')) {
      normalizedBranch = 'CE';
    }

    const query = {
      semester: sem,
      branch: normalizedBranch
    };

    const list = await assignmentsCollection.find(query).sort({ uploadedAt: -1 }).toArray();
    return res.json(list);
  } catch (error) {
    console.error("Fetch student assignments error:", error);
    return res.status(500).json({ message: "Failed to fetch student assignments" });
  }
});

// POST: Submit assignment solution by a student
app.post("/api/student/assignment/submit", authMiddleware, async (req, res) => {
  const { assignmentId, submissionText, fileName, fileData } = req.body;
  const username = req.user.username;

  if (!assignmentId || !submissionText) {
    return res.status(400).json({ message: "Assignment ID and submission text are required." });
  }

  if (!submissionsCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    let dbFilePath = "";
    if (fileName && fileData) {
      const base64Data = fileData.replace(/^data:.*?;base64,/, "");
      const buffer = Buffer.from(base64Data, 'base64');
      const uniqueFileName = `${Date.now()}_sub_${fileName.replace(/[^a-zA-Z0-9.-]/g, '_')}`;
      const filePath = path.join(assignmentsDir, uniqueFileName);
      fs.writeFileSync(filePath, buffer);
      dbFilePath = `/assignments-files/${uniqueFileName}`;
    }

    const submission = {
      assignmentId,
      studentUsername: username,
      submissionText,
      fileName: fileName || "",
      filePath: dbFilePath,
      status: "Submitted",
      submittedAt: new Date().toISOString()
    };

    await submissionsCollection.updateOne(
      { studentUsername: username, assignmentId },
      { $set: submission },
      { upsert: true }
    );

    return res.json({ message: "Assignment solution submitted successfully!" });
  } catch (error) {
    console.error("Submit assignment solution error:", error);
    return res.status(500).json({ message: "Failed to submit assignment solution." });
  }
});

// GET: Fetch submissions for the logged-in student
app.get("/api/student/my-submissions", authMiddleware, async (req, res) => {
  const username = req.user.username;

  if (!submissionsCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const list = await submissionsCollection.find({ studentUsername: username }).toArray();
    return res.json(list);
  } catch (error) {
    console.error("Fetch student submissions error:", error);
    return res.status(500).json({ message: "Failed to fetch student submissions." });
  }
});

// GET: Fetch submissions for a specific assignment or all (Admin/HOD required)
app.get("/api/admin/submissions", authMiddleware, async (req, res) => {
  if (!submissionsCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  const { assignmentId } = req.query;
  const filter = assignmentId ? { assignmentId } : {};

  try {
    const list = await submissionsCollection.find(filter).sort({ submittedAt: -1 }).toArray();
    return res.json(list);
  } catch (error) {
    console.error("Fetch admin submissions error:", error);
    return res.status(500).json({ message: "Failed to fetch submissions." });
  }
});

// Helper functions for AI insights
async function calculateAIPredictions(username, branch, semester) {
  if (!attendanceCollection || !timetablesCollection) {
    return { predictedPercentage: 100, trendDirection: "stable", explanation: "No history found.", totalMarked: 0, remainingOpportunities: 0, totalSemesterOpportunities: 60 };
  }
  
  const allRecords = await attendanceCollection.find({ username }).toArray();
  const presents = allRecords.filter(r => r.status === 'Present').length;
  const totalMarked = allRecords.length;
  const currentPercentage = totalMarked > 0 ? Math.round((presents / totalMarked) * 100) : 100;
  
  const normalizedBranch = (branch || 'CSE').trim().toUpperCase();
  const slots = await timetablesCollection.find({
    semester: Number(semester || 1),
    branch: normalizedBranch
  }).toArray();
  
  const weeklyClassOpportunities = slots.length;
  const totalSemesterOpportunities = weeklyClassOpportunities > 0 ? weeklyClassOpportunities * 15 : 60;
  
  const remainingOpportunities = Math.max(0, totalSemesterOpportunities - totalMarked);
  
  const currentRate = totalMarked > 0 ? (presents / totalMarked) : 1.0;
  const predictedPresentsTrend = presents + Math.round(remainingOpportunities * currentRate);
  const totalPredictedTrend = totalMarked + remainingOpportunities;
  const predictedPercentage = totalPredictedTrend > 0 ? Math.round((predictedPresentsTrend / totalPredictedTrend) * 100) : 100;
  
  const predictedPresentsBest = presents + remainingOpportunities;
  const predictedPercentageBest = totalPredictedTrend > 0 ? Math.round((predictedPresentsBest / totalPredictedTrend) * 100) : 100;
  
  const predictedPercentageWorst = totalPredictedTrend > 0 ? Math.round((presents / totalPredictedTrend) * 100) : 0;
  
  let trendDirection = "stable";
  if (totalMarked >= 5) {
    const recentRecords = allRecords.slice(-5);
    const recentPresents = recentRecords.filter(r => r.status === 'Present').length;
    const recentRate = recentPresents / recentRecords.length;
    if (recentRate > currentRate + 0.05) {
      trendDirection = "improving";
    } else if (recentRate < currentRate - 0.05) {
      trendDirection = "declining";
    }
  }
  
  let explanation = "";
  if (predictedPercentage >= 80) {
    explanation = "Your attendance trend is strong. If you maintain this pace, you will comfortably clear the 75% mandate.";
  } else if (predictedPercentage >= 75) {
    explanation = "Warning: You are borderline. A few missed classes could push you below the 75% requirement.";
  } else {
    explanation = "Critical Alert: Your current attendance rate will lead to shortage of attendance (<75%). Immediate improvement required.";
  }
  
  return {
    currentPercentage,
    predictedPercentage,
    trendDirection,
    explanation,
    futureScenarios: {
      attendAll: predictedPercentageBest,
      missAll: predictedPercentageWorst
    },
    totalMarked,
    remainingOpportunities,
    totalSemesterOpportunities
  };
}

async function calculateBehaviorScore(username, branch, semester) {
  let consistencyScore = 100;
  let attendanceRate = 100;
  
  const allRecords = await attendanceCollection.find({ username }).sort({ date: 1 }).toArray();
  const totalMarked = allRecords.length;
  
  if (totalMarked > 0) {
    const presents = allRecords.filter(r => r.status === 'Present').length;
    attendanceRate = (presents / totalMarked) * 100;
    
    let consecutiveAbsents = 0;
    let maxConsecutiveAbsents = 0;
    allRecords.forEach(r => {
      if (r.status === 'Absent') {
        consecutiveAbsents++;
        if (consecutiveAbsents > maxConsecutiveAbsents) {
          maxConsecutiveAbsents = consecutiveAbsents;
        }
      } else {
        consecutiveAbsents = 0;
      }
    });
    
    consistencyScore = Math.max(0, 100 - (maxConsecutiveAbsents * 15));
  }
  
  let assignmentCompletionScore = 100;
  if (assignmentsCollection && submissionsCollection) {
    const sem = Number(semester || 1);
    const branchUpper = (branch || 'CSE').trim().toUpperCase();
    
    const totalAssignments = await assignmentsCollection.countDocuments({
      semester: sem,
      branch: branchUpper
    });
    
    if (totalAssignments > 0) {
      const studentSubmissions = await submissionsCollection.countDocuments({
        studentUsername: username,
        status: "Submitted"
      });
      assignmentCompletionScore = Math.round((studentSubmissions / totalAssignments) * 100);
    }
  }
  
  let faceRegistered = false;
  let biometricAdoptionScore = 100;
  if (usersCollection) {
    const student = await usersCollection.findOne({ username });
    if (student && student.faceRegistered) {
      faceRegistered = true;
    } else {
      faceRegistered = false;
      biometricAdoptionScore = 0;
    }
  }
  
  if (faceRegistered && totalMarked > 0) {
    const faceMarkedCount = allRecords.filter(r => r.markedVia === 'face').length;
    const slotMarkedCount = allRecords.filter(r => r.slotId).length;
    if (slotMarkedCount > 0) {
      biometricAdoptionScore = Math.round((faceMarkedCount / slotMarkedCount) * 100);
    } else {
      biometricAdoptionScore = 100;
    }
  }
  
  const score = Math.round((attendanceRate * 0.4) + (consistencyScore * 0.2) + (assignmentCompletionScore * 0.2) + (biometricAdoptionScore * 0.2));
  
  let rating = "Good";
  let feedback = [];
  
  if (score >= 90) {
    rating = "Excellent";
    feedback.push("Exceptional dedication! High consistency and perfect alignment with biometrics and academic uploads.");
  } else if (score >= 70) {
    rating = "Good";
    feedback.push("Good behavior overall, but there's room for improvement.");
    if (!faceRegistered) {
      feedback.push("Register your face profile to speed up class check-ins using biometrics.");
    } else if (biometricAdoptionScore < 80) {
      feedback.push("Try to use biometric face scan more frequently when checking into classes.");
    }
    if (assignmentCompletionScore < 80) {
      feedback.push("Complete and submit pending course assignments to stay on track.");
    }
  } else {
    rating = "Needs Improvement";
    feedback.push("Warning: Behavioral flags detected. Irregular patterns or low academic submission rates.");
    if (attendanceRate < 75) {
      feedback.push("Attendance is below 75% limit. Attend classes consistently to avoid shortages.");
    }
    if (assignmentCompletionScore < 50) {
      feedback.push("Multiple assignments are outstanding. Please review your pending solutions list.");
    }
  }
  
  return {
    score,
    rating,
    feedback,
    metrics: {
      attendanceConsistency: Math.round(attendanceRate),
      regularity: Math.round(consistencyScore),
      biometricAdoption: Math.round(biometricAdoptionScore),
      assignmentCompletion: Math.round(assignmentCompletionScore)
    }
  };
}

function calculateAcademicHealthIndex(attendanceRate, behaviorScore, assignmentCompletion) {
  const health = Math.round((attendanceRate * 0.4) + (behaviorScore * 0.3) + (assignmentCompletion * 0.3));
  let level = "Average Performance";
  if (health >= 85) {
    level = "High Performance";
  } else if (health < 75) {
    level = "At Risk";
  }
  return { health, level };
}

async function getAIInsightsData(username) {
  const user = await usersCollection.findOne({ username });
  if (!user) {
    throw new Error("Student not found");
  }

  const attendanceRecord = await calculateAIPredictions(username, user.branch, user.semester);
  const behaviorRecord = await calculateBehaviorScore(username, user.branch, user.semester);
  const academicRecord = calculateAcademicHealthIndex(
    attendanceRecord.currentPercentage,
    behaviorRecord.score,
    behaviorRecord.metrics.assignmentCompletion
  );

  const lowAttendanceAlert = attendanceRecord.currentPercentage < 75 || attendanceRecord.predictedPercentage < 75;

  return {
    studentInfo: {
      name: user.name || username.split('@')[0],
      enrollmentId: user.enrollmentId || 'STU-UNKNOWN',
      email: username,
      semester: user.semester || 1,
      branch: user.branch || 'CSE'
    },
    attendance: {
      currentPercentage: attendanceRecord.currentPercentage,
      totalMarked: attendanceRecord.totalMarked,
      presentDays: attendanceRecord.totalMarked > 0 ? Math.round((attendanceRecord.currentPercentage * attendanceRecord.totalMarked) / 100) : 0,
      absentDays: attendanceRecord.totalMarked - (attendanceRecord.totalMarked > 0 ? Math.round((attendanceRecord.currentPercentage * attendanceRecord.totalMarked) / 100) : 0)
    },
    prediction: {
      predictedPercentage: attendanceRecord.predictedPercentage,
      trendDirection: attendanceRecord.trendDirection,
      explanation: attendanceRecord.explanation,
      futureScenarios: attendanceRecord.futureScenarios,
      remainingOpportunities: attendanceRecord.remainingOpportunities,
      totalSemesterOpportunities: attendanceRecord.totalSemesterOpportunities
    },
    behavior: behaviorRecord,
    performanceTrack: {
      academicHealth: academicRecord.health,
      level: academicRecord.level
    },
    lowAttendanceAlert
  };
}

// GET: Fetch AI insights for the logged-in student
app.get("/api/student/ai-insights", authMiddleware, async (req, res) => {
  if (!usersCollection || !attendanceCollection || !timetablesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const data = await getAIInsightsData(req.user.username);
    return res.json(data);
  } catch (error) {
    console.error("AI insights fetch error:", error);
    return res.status(500).json({ message: error.message || "Failed to load AI insights." });
  }
});

// GET: Fetch AI insights for a specific student (Admin / HOD)
app.get("/api/admin/student-ai-insights/:studentId", authMiddleware, async (req, res) => {
  if (!usersCollection || !attendanceCollection || !timetablesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  const { studentId } = req.params;
  try {
    let query;
    if (studentId.includes("@")) {
      query = { username: studentId };
    } else {
      query = { _id: new ObjectId(studentId) };
    }
    const student = await usersCollection.findOne(query);
    if (!student) {
      return res.status(404).json({ message: "Student not found." });
    }

    const data = await getAIInsightsData(student.username);
    return res.json(data);
  } catch (error) {
    console.error("Admin student AI insights error:", error);
    return res.status(500).json({ message: error.message || "Failed to fetch student AI analytics." });
  }
});

// --- MST EXAM TIMETABLE ENDPOINTS ---

// POST: Add a new MST timetable slot
app.post("/api/hod/mst-timetable", authMiddleware, async (req, res) => {
  const { semester, branch, subject, date, time, roomNumber, examType } = req.body;

  if (!semester || !branch || !subject || !date || !time || !roomNumber || !examType) {
    return res.status(400).json({ message: "All fields are required: semester, branch, subject, date, time, roomNumber, examType." });
  }

  if (!mstTimetablesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const entry = {
      semester: Number(semester),
      branch: branch.toUpperCase(),
      subject,
      date,
      time,
      roomNumber,
      examType,
      createdAt: new Date()
    };
    
    await mstTimetablesCollection.insertOne(entry);
    return res.status(201).json({ message: "MST slot added successfully", slot: entry });
  } catch (error) {
    console.error("Add MST slot error:", error);
    return res.status(500).json({ message: "Failed to add MST timetable slot" });
  }
});

// DELETE: Remove an MST slot by ID
app.delete("/api/hod/mst-timetable/:id", authMiddleware, async (req, res) => {
  const { id } = req.params;

  if (!mstTimetablesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const result = await mstTimetablesCollection.deleteOne({ _id: new ObjectId(id) });
    if (result.deletedCount === 0) {
      return res.status(404).json({ message: "MST slot not found" });
    }
    return res.json({ message: "MST slot removed successfully" });
  } catch (error) {
    console.error("Delete MST slot error:", error);
    return res.status(500).json({ message: "Failed to delete MST slot" });
  }
});

// GET: Fetch MST timetable slots (available for all authenticated users)
app.get("/api/mst-timetable", authMiddleware, async (req, res) => {
  const { semester, branch } = req.query;

  if (!mstTimetablesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const query = {};
    if (semester) query.semester = Number(semester);
    if (branch) query.branch = branch.toUpperCase();

    const slots = await mstTimetablesCollection.find(query).toArray();
    return res.json(slots);
  } catch (error) {
    console.error("Fetch MST timetable slots error:", error);
    return res.status(500).json({ message: "Failed to fetch MST timetable schedule" });
  }
});


// --- MST MARKS ENDPOINTS ---

// Admin: Fetch list of students for MST marks entry
app.get("/api/admin/mst-students", authMiddleware, async (req, res) => {
  if (!usersCollection || !adminsCollection || !mstMarksCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    // Find active admin profile
    const admin = await adminsCollection.findOne({ adminId: req.user.username });
    if (!admin) {
      return res.status(404).json({ message: "Admin account not found" });
    }

    const filter = { role: "student" };
    if (admin.semester) {
      filter.semester = Number(admin.semester);
    }
    if (admin.branch) {
      filter.branch = admin.branch.toUpperCase();
    }

    const students = await usersCollection.find(filter).toArray();
    const result = [];

    for (const student of students) {
      const markDoc = await mstMarksCollection.findOne({
        studentId: student.enrollmentId,
        subject: admin.subject
      });

      result.push({
        studentId: student.enrollmentId,
        name: student.name,
        email: student.email,
        semester: student.semester,
        branch: student.branch,
        mst1: markDoc ? markDoc.mst1 : null,
        mst2: markDoc ? markDoc.mst2 : null
      });
    }

    return res.json({
      adminSubject: admin.subject,
      adminSemester: admin.semester,
      adminBranch: admin.branch,
      students: result
    });
  } catch (error) {
    console.error("Fetch MST students error:", error);
    return res.status(500).json({ message: "Failed to fetch students for marks entry" });
  }
});

// Admin: Post or Update MST marks for a student
app.post("/api/admin/mst-marks", authMiddleware, async (req, res) => {
  const { studentId, mst1, mst2 } = req.body;

  if (!studentId) {
    return res.status(400).json({ message: "studentId is required" });
  }

  if (!adminsCollection || !mstMarksCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    // Find the logged-in admin to determine the subject they teach
    const admin = await adminsCollection.findOne({ adminId: req.user.username });
    if (!admin) {
      return res.status(404).json({ message: "Admin account not found" });
    }

    const subject = admin.subject;
    const semester = admin.semester;
    const branch = admin.branch;

    const filter = { studentId, subject };
    const update = {
      $set: {
        studentId,
        subject,
        semester,
        branch,
        mst1: mst1 === null || mst1 === undefined || mst1 === '' ? null : Number(mst1),
        mst2: mst2 === null || mst2 === undefined || mst2 === '' ? null : Number(mst2),
        updatedBy: admin.adminId,
        updatedAt: new Date()
      }
    };

    await mstMarksCollection.updateOne(filter, update, { upsert: true });
    return res.json({ message: "MST marks updated successfully" });
  } catch (error) {
    console.error("Save MST marks error:", error);
    return res.status(500).json({ message: "Failed to update MST marks" });
  }
});

// Student: Fetch MST marks for the logged-in student
app.get("/api/student/mst-marks", authMiddleware, async (req, res) => {
  if (!usersCollection || !mstMarksCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const student = await usersCollection.findOne({ username: req.user.username });
    if (!student) {
      return res.status(404).json({ message: "Student account not found" });
    }

    const marks = await mstMarksCollection.find({ studentId: student.enrollmentId }).toArray();
    return res.json(marks);
  } catch (error) {
    console.error("Fetch student MST marks error:", error);
    return res.status(500).json({ message: "Failed to fetch MST marks" });
  }
});

// --- UNIVERSITY EXAM TIMETABLE ENDPOINTS ---

// POST: Upload a University timetable image
app.post("/api/hod/uni-timetable", authMiddleware, async (req, res) => {
  const { semester, branch, fileName, fileData } = req.body;

  if (!semester || !branch || !fileName || !fileData) {
    return res.status(400).json({ message: "All fields are required: semester, branch, fileName, fileData." });
  }

  if (!uniTimetablesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    // Save base64 image file to disk
    const base64Data = fileData.replace(/^data:.*?;base64,/, "");
    const buffer = Buffer.from(base64Data, 'base64');
    
    const uniqueFileName = `${Date.now()}_uni_${fileName.replace(/[^a-zA-Z0-9.-]/g, '_')}`;
    const filePath = path.join(uniTimetableDir, uniqueFileName);
    
    fs.writeFileSync(filePath, buffer);
    const dbFilePath = `/uni-timetable-images/${uniqueFileName}`;

    const entry = {
      semester: Number(semester),
      branch: branch.toUpperCase(),
      fileName,
      filePath: dbFilePath,
      uploadedBy: req.user.username,
      uploadedAt: new Date().toISOString()
    };
    
    await uniTimetablesCollection.insertOne(entry);
    return res.status(201).json({ message: "University exam timetable image uploaded successfully", slot: entry });
  } catch (error) {
    console.error("Upload University timetable error:", error);
    return res.status(500).json({ message: "Failed to upload University timetable" });
  }
});

// DELETE: Remove a University timetable image
app.delete("/api/hod/uni-timetable/:id", authMiddleware, async (req, res) => {
  const { id } = req.params;

  if (!uniTimetablesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const entry = await uniTimetablesCollection.findOne({ _id: new ObjectId(id) });
    if (!entry) {
      return res.status(404).json({ message: "University timetable not found" });
    }

    // Delete the file from disk if it exists
    if (entry.filePath) {
      const fileFullPath = path.join(__dirname, entry.filePath);
      if (fs.existsSync(fileFullPath)) {
        try {
          fs.unlinkSync(fileFullPath);
        } catch (err) {
          console.warn("Could not delete file from disk:", err.message);
        }
      }
    }

    await uniTimetablesCollection.deleteOne({ _id: new ObjectId(id) });
    return res.json({ message: "University exam timetable removed successfully" });
  } catch (error) {
    console.error("Delete University timetable error:", error);
    return res.status(500).json({ message: "Failed to delete University timetable" });
  }
});

// GET: Fetch University timetable slots (available for all authenticated users)
app.get("/api/uni-timetable", authMiddleware, async (req, res) => {
  const { semester, branch } = req.query;

  if (!uniTimetablesCollection) {
    return res.status(500).json({ message: "Database connection is not ready" });
  }

  try {
    const query = {};
    if (semester) query.semester = Number(semester);
    if (branch) query.branch = branch.toUpperCase();

    const slots = await uniTimetablesCollection.find(query).sort({ uploadedAt: -1 }).toArray();
    return res.json(slots);
  } catch (error) {
    console.error("Fetch University timetable error:", error);
    return res.status(500).json({ message: "Failed to fetch University timetable" });
  }
});

app.get("/", (req, res) => {
  res.json({ message: "Backend API is running" });
});

async function start() {
  if (!MONGO_URI) {
    console.error("MONGO_URI is required in .env");
    process.exit(1);
  }

  console.log("Using MongoDB URI:", MONGO_URI.startsWith("mongodb+srv") ? "mongodb+srv://..." : MONGO_URI.replace(/(mongodb:\/\/[^:]+:)[^@]+(@.*)/, "$1***$2"));
  console.log("MongoDB database name:", MONGO_DB_NAME);

  const clientOptions = {
  serverSelectionTimeoutMS: 10000,
};

  if (MONGO_TLS_INSECURE) {
    clientOptions.tlsInsecure = true;
  } else {
    if (MONGO_TLS_ALLOW_INVALID_CERTS) {
      clientOptions.tlsAllowInvalidCertificates = true;
    }

    if (MONGO_TLS_ALLOW_INVALID_HOSTNAMES) {
      clientOptions.tlsAllowInvalidHostnames = true;
    }
  }

  const client = new MongoClient(MONGO_URI, clientOptions);

  try {
    await client.connect();
    const db = client.db(MONGO_DB_NAME);
    usersCollection = db.collection("users");
    await usersCollection.createIndex({ username: 1 }, { unique: true });

    adminsCollection = db.collection("admins");
    await adminsCollection.createIndex({ adminId: 1 }, { unique: true });

    hodsCollection = db.collection("hods");
    await hodsCollection.createIndex({ username: 1 }, { unique: true });

    // Seed default HOD account
    const hodExists = await hodsCollection.findOne({ role: "hod" });
    if (!hodExists) {
      const passwordHash = await bcrypt.hash("hod123", 10);
      await hodsCollection.insertOne({
        username: "HOD-001",
        email: "hod@student.edu",
        name: "Head of Department",
        role: "hod",
        passwordHash,
        createdAt: new Date()
      });
      console.log("Default HOD account seeded successfully in hods collection (HOD-001 / hod123)");
    }

    // Seed default Student account
    const studentExists = await usersCollection.findOne({ enrollmentId: "STU-2024-001" });
    if (!studentExists) {
      const passwordHash = await bcrypt.hash("student123", 10);
      await usersCollection.insertOne({
        username: "student@student.edu",
        enrollmentId: "STU-2024-001",
        email: "student@student.edu",
        name: "Bhavesh Chouhan",
        semester: 4,
        branch: "Computer Science",
        role: "student",
        passwordHash,
        createdAt: new Date()
      });
      console.log("Default Student account seeded successfully in users collection (STU-2024-001 / student123)");
    }

    attendanceCollection = db.collection("attendance");
    try {
      const deleteResult = await attendanceCollection.deleteMany({
        date: "2026-06-20",
        status: "Absent"
      });
      console.log(`Cleaned up ${deleteResult.deletedCount} erroneous absent records for today.`);
    } catch (err) {
      console.warn("Could not clean up legacy absent records:", err.message);
    }
    try {
      await attendanceCollection.dropIndex("username_1_date_1");
      console.log("Dropped legacy unique index username_1_date_1 successfully.");
    } catch (e) {
      console.log("Legacy index username_1_date_1 did not exist or could not be dropped:", e.message);
    }
    try {
      await attendanceCollection.createIndex({ username: 1, date: 1, slotId: 1 }, { unique: true });
      console.log("Successfully created unique index on username_1_date_1_slotId_1.");
    } catch (e) {
      console.warn("Could not create unique index on attendance:", e.message);
    }

    noticesCollection = db.collection("notices");

    timetablesCollection = db.collection("timetables");

    assignmentsCollection = db.collection("assignments");

    submissionsCollection = db.collection("submissions");
    try {
      await submissionsCollection.createIndex({ studentUsername: 1, assignmentId: 1 }, { unique: true });
      console.log("Successfully created unique index on submissions collection.");
    } catch (e) {
      console.warn("Could not create unique index on submissions:", e.message);
    }

    mstTimetablesCollection = db.collection("mst_timetables");
    mstMarksCollection = db.collection("mst_marks");
    uniTimetablesCollection = db.collection("uni_timetables");
    try {
      await mstMarksCollection.createIndex({ studentId: 1, subject: 1 }, { unique: true });
      console.log("Successfully created unique index on mst_marks collection.");
    } catch (e) {
      console.warn("Could not create unique index on mst_marks:", e.message);
    }

    const server = app.listen(PORT, () => {
      console.log(`Server listening on port ${PORT}`);
      console.log(`Connected to MongoDB database: ${MONGO_DB_NAME}`);
    });
    initSocket(server);
  } catch (error) {
  console.error("MongoDB connection failed:", error);

  console.log("⚠️ Server starting WITHOUT database connection...");

  const server = app.listen(PORT, () => {
    console.log(`Server running on port ${PORT} (NO DB)`);
  });
  initSocket(server);
}
}

function initSocket(server) {
  try {
    const { Server } = require("socket.io");
    const io = new Server(server, {
      cors: {
        origin: "*"
      }
    });

    io.on("connection", (socket) => {
      console.log("User Connected");

      socket.on("newNotice", (data) => {
        io.emit("noticeReceived", data);
      });
    });
  } catch (e) {
    console.error("Failed to initialize Socket.io:", e.message);
  }
}

start();
