require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const Tenant = require('./models/Tenant');
const User = require('./models/User');

const seedData = async () => {
  try {
    await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/matrimony_saas');
    console.log('[Connected to MongoDB for Seeding]');

    // Find or create 'royal' tenant
    let tenant = await Tenant.findOne({ subdomain: 'royal' });
    if (!tenant) {
      tenant = await Tenant.create({
        name: 'Royal Matchmakers',
        subdomain: 'royal',
        branding: {
          logoUrl: '',
          colors: { primary: '#E11D48', secondary: '#4F46E5', accent: '#F59E0B' },
          tagline: 'Connecting Hearts with Royal Heritage'
        },
        contact: {
          email: 'contact@royalmatch.com',
          phone: '+91 9876543210'
        },
        saasSubscription: {
          plan: 'growth',
          status: 'active',
          maxMembers: 3000
        }
      });
      console.log(`[Created Tenant]: ${tenant.name} (${tenant.subdomain})`);
    } else {
      console.log(`[Found Existing Tenant]: ${tenant.name} (${tenant.subdomain})`);
    }

    // Clear existing sample users for this tenant to avoid duplicates
    await User.deleteMany({ tenantId: tenant._id, email: { $regex: /@sample\.com$/ } });

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash('password123', salt);

    const sampleProfiles = [
      {
        email: 'ananya.sharma@sample.com',
        phone: '+91 9811223344',
        personal: {
          firstName: 'Ananya',
          lastName: 'Sharma',
          gender: 'female',
          dob: new Date('1998-04-12'),
          maritalStatus: 'never_married',
          heightCm: 165,
          weightKg: 54,
          motherTongue: 'Hindi',
          aboutMe: 'Software Architect at a leading tech firm in Bangalore. Love classical dance, hiking on weekends, and reading philosophy. Looking for an educated, empathetic life partner.'
        },
        religious: {
          religion: 'Hindu',
          caste: 'Brahmin',
          gotra: 'Kashyap',
          rashi: 'Mesha',
          nakshatra: 'Ashwini',
          manglik: 'no'
        },
        professional: {
          highestEducation: 'M.Tech / B.Tech (IIT)',
          educationField: 'Computer Science',
          employedIn: 'private',
          occupation: 'Senior Software Engineer',
          annualIncome: 3200000
        },
        location: { country: 'India', state: 'Karnataka', city: 'Bangalore' },
        family: { familyType: 'nuclear', familyValues: 'moderate', brothersCount: 1, sistersCount: 0 },
        lifestyle: { diet: 'veg', smoking: 'no', drinking: 'no' },
        photos: [{ url: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=600&q=80', isProfilePicture: true, isApproved: true }],
        verification: { isEmailVerified: true, isPhoneVerified: true, isGovtIdVerified: true, verificationBadge: true },
        membership: { planType: 'gold', contactsRemaining: 25 }
      },
      {
        email: 'priya.patel@sample.com',
        phone: '+91 9822334455',
        personal: {
          firstName: 'Priya',
          lastName: 'Patel',
          gender: 'female',
          dob: new Date('1997-08-23'),
          maritalStatus: 'never_married',
          heightCm: 162,
          weightKg: 52,
          motherTongue: 'Gujarati',
          aboutMe: 'Chartered Accountant working with Big 4 consulting. Warm, family-oriented, and love cooking gourmet food. Looking for a progressive and caring partner.'
        },
        religious: {
          religion: 'Hindu',
          caste: 'Patel',
          rashi: 'Simha',
          nakshatra: 'Magha',
          manglik: 'no'
        },
        professional: {
          highestEducation: 'CA / M.Com',
          educationField: 'Finance & Taxation',
          employedIn: 'private',
          occupation: 'Chartered Accountant',
          annualIncome: 2400000
        },
        location: { country: 'India', state: 'Maharashtra', city: 'Mumbai' },
        family: { familyType: 'joint', familyValues: 'traditional', brothersCount: 0, sistersCount: 1 },
        lifestyle: { diet: 'veg', smoking: 'no', drinking: 'no' },
        photos: [{ url: 'https://images.unsplash.com/photo-1517841905240-472988babdf9?auto=format&fit=crop&w=600&q=80', isProfilePicture: true, isApproved: true }],
        verification: { isEmailVerified: true, isPhoneVerified: true, isGovtIdVerified: true, verificationBadge: true },
        membership: { planType: 'platinum', contactsRemaining: 75 }
      },
      {
        email: 'sneha.iyer@sample.com',
        phone: '+91 9833445566',
        personal: {
          firstName: 'Sneha',
          lastName: 'Iyer',
          gender: 'female',
          dob: new Date('1999-01-15'),
          maritalStatus: 'never_married',
          heightCm: 168,
          weightKg: 56,
          motherTongue: 'Tamil',
          aboutMe: 'Doctor (MD Pediatrics). Passionate about healthcare, Carnatic music, and international travel. Seeking an ambitious and supportive soulmate.'
        },
        religious: {
          religion: 'Hindu',
          caste: 'Iyer',
          gotra: 'Vadhula',
          rashi: 'Dhanu',
          nakshatra: 'Moola',
          manglik: 'no'
        },
        professional: {
          highestEducation: 'MBBS, MD',
          educationField: 'Medicine / Pediatrics',
          employedIn: 'government',
          occupation: 'Pediatrician Specialist',
          annualIncome: 2800000
        },
        location: { country: 'India', state: 'Tamil Nadu', city: 'Chennai' },
        family: { familyType: 'nuclear', familyValues: 'moderate', brothersCount: 0, sistersCount: 0 },
        lifestyle: { diet: 'veg', smoking: 'no', drinking: 'no' },
        photos: [{ url: 'https://images.unsplash.com/photo-1524504388940-b1c1722653e1?auto=format&fit=crop&w=600&q=80', isProfilePicture: true, isApproved: true }],
        verification: { isEmailVerified: true, isPhoneVerified: true, isGovtIdVerified: true, verificationBadge: true },
        membership: { planType: 'silver', contactsRemaining: 10 }
      },
      {
        email: 'rohan.verma@sample.com',
        phone: '+91 9844556677',
        personal: {
          firstName: 'Rohan',
          lastName: 'Verma',
          gender: 'male',
          dob: new Date('1995-11-04'),
          maritalStatus: 'never_married',
          heightCm: 180,
          weightKg: 76,
          motherTongue: 'Hindi',
          aboutMe: 'Product Manager at a FinTech startup in Gurgaon. Avid cyclist, coffee enthusiast, and lifelong learner. Looking for an energetic and kind-hearted life partner.'
        },
        religious: {
          religion: 'Hindu',
          caste: 'Kayastha',
          gotra: 'Kashyap',
          rashi: 'Vrishchika',
          nakshatra: 'Anuradha',
          manglik: 'anshik'
        },
        professional: {
          highestEducation: 'MBA (IIM) / B.Tech',
          educationField: 'Business & Technology',
          employedIn: 'private',
          occupation: 'Principal Product Manager',
          annualIncome: 4500000
        },
        location: { country: 'India', state: 'Haryana', city: 'Gurgaon' },
        family: { familyType: 'nuclear', familyValues: 'liberal', brothersCount: 1, sistersCount: 1 },
        lifestyle: { diet: 'eggetarian', smoking: 'no', drinking: 'occasionally' },
        photos: [{ url: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=600&q=80', isProfilePicture: true, isApproved: true }],
        verification: { isEmailVerified: true, isPhoneVerified: true, isGovtIdVerified: true, verificationBadge: true },
        membership: { planType: 'platinum', contactsRemaining: 60 }
      },
      {
        email: 'aditya.kulkarni@sample.com',
        phone: '+91 9855667788',
        personal: {
          firstName: 'Aditya',
          lastName: 'Kulkarni',
          gender: 'male',
          dob: new Date('1996-03-29'),
          maritalStatus: 'never_married',
          heightCm: 178,
          weightKg: 72,
          motherTongue: 'Marathi',
          aboutMe: 'Civil Engineer & Real Estate Entrepreneur based in Pune. Values integrity, family ties, and adventure sports. Looking for a cheerful and understanding partner.'
        },
        religious: {
          religion: 'Hindu',
          caste: 'Brahmin',
          rashi: 'Karka',
          nakshatra: 'Pushya',
          manglik: 'no'
        },
        professional: {
          highestEducation: 'M.S / B.E',
          educationField: 'Civil Engineering',
          employedIn: 'business',
          occupation: 'Founder & Managing Director',
          annualIncome: 5500000
        },
        location: { country: 'India', state: 'Maharashtra', city: 'Pune' },
        family: { familyType: 'joint', familyValues: 'moderate', brothersCount: 1, sistersCount: 0 },
        lifestyle: { diet: 'veg', smoking: 'no', drinking: 'no' },
        photos: [{ url: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=600&q=80', isProfilePicture: true, isApproved: true }],
        verification: { isEmailVerified: true, isPhoneVerified: true, isGovtIdVerified: true, verificationBadge: true },
        membership: { planType: 'gold', contactsRemaining: 30 }
      },
      {
        email: 'arjun.nair@sample.com',
        phone: '+91 9866778899',
        personal: {
          firstName: 'Arjun',
          lastName: 'Nair',
          gender: 'male',
          dob: new Date('1994-07-19'),
          maritalStatus: 'never_married',
          heightCm: 183,
          weightKg: 80,
          motherTongue: 'Malayalam',
          aboutMe: 'Investment Banker working with international portfolio management. Football enthusiast and travel photographer. Seeking an ambitious and cultured companion.'
        },
        religious: {
          religion: 'Hindu',
          caste: 'Nair',
          rashi: 'Mithuna',
          nakshatra: 'Punarvasu',
          manglik: 'no'
        },
        professional: {
          highestEducation: 'CFA / MBA',
          educationField: 'Finance & Economics',
          employedIn: 'private',
          occupation: 'VP - Investment Banking',
          annualIncome: 6500000
        },
        location: { country: 'India', state: 'Maharashtra', city: 'Mumbai' },
        family: { familyType: 'nuclear', familyValues: 'liberal', brothersCount: 0, sistersCount: 1 },
        lifestyle: { diet: 'non_veg', smoking: 'no', drinking: 'occasionally' },
        photos: [{ url: 'https://images.unsplash.com/photo-1492562080023-ab3db95bfbce?auto=format&fit=crop&w=600&q=80', isProfilePicture: true, isApproved: true }],
        verification: { isEmailVerified: true, isPhoneVerified: true, isGovtIdVerified: true, verificationBadge: true },
        membership: { planType: 'platinum', contactsRemaining: 80 }
      }
    ];

    for (const p of sampleProfiles) {
      await User.create({
        tenantId: tenant._id,
        passwordHash,
        ...p
      });
    }

    console.log(`[Success] Seeded ${sampleProfiles.length} realistic profiles for tenant '${tenant.subdomain}'!`);
    process.exit(0);
  } catch (err) {
    console.error('[Seeding Error]:', err);
    process.exit(1);
  }
};

seedData();
