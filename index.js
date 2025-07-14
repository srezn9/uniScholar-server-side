// require("dotenv").config
const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");

dotenv.config();
const stripe = require("stripe")(process.env.PAYMENT_GATEAWAY_KEY);
const app = express();
const port = process.env.PORT || 5000;

// middleware
app.use(cors());
app.use(express.json());

// MongoDB URI
const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.2mzifpv.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

// Create MongoDB client
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

// Run the DB and API setup
async function run() {
  try {
    const unischolarDB = client.db("unischolarDB");
    const scholarshipsCollection = unischolarDB.collection("scholarships");
    const appliedCollection = unischolarDB.collection("appliedScholarships");
    const reviewsCollection = unischolarDB.collection("reviews");
    const usersCollection = unischolarDB.collection("users");

    // Get all scholarships
    app.get("/scholarships", async (req, res) => {
      try {
        const scholarships = await scholarshipsCollection.find().toArray();
        res.send(scholarships);
      } catch (error) {
        console.error("Error fetching scholarships:", error);
        res.status(500).send({ message: "Failed to fetch scholarships" });
      }
    });

    // Add Scholarship - Moderator
    app.post("/scholarships", async (req, res) => {
      const data = req.body;

      if (
        !data.scholarshipName ||
        !data.universityName ||
        !data.universityLogo ||
        !data.country ||
        !data.city ||
        !data.subjectName ||
        !data.scholarshipCategory ||
        !data.degree ||
        !data.applicationFees ||
        !data.serviceCharge ||
        !data.applicationDeadline ||
        !data.postDate ||
        !data.postedBy
      ) {
        return res.status(400).send({ message: "Missing required fields" });
      }

      try {
        // Convert city and country into a location object
        const scholarshipData = {
          ...data,
          location: {
            city: data.city,
            country: data.country,
          },
        };

        // Optionally remove flat city/country to avoid duplication
        delete scholarshipData.city;
        delete scholarshipData.country;

        const result = await scholarshipsCollection.insertOne(scholarshipData);
        res.send(result);
      } catch (error) {
        console.error("Error adding scholarship:", error);
        res.status(500).send({ message: "Failed to add scholarship" });
      }
    });

    // Top Scholarships route
    app.get("/scholarships/top", async (req, res) => {
      try {
        const topScholarships = await scholarshipsCollection
          .find({})
          .sort({ applicationFees: 1, postDate: -1 }) // low fees + recent first
          .limit(6)
          .toArray();

        res.send(topScholarships);
      } catch (error) {
        console.error("Error fetching top scholarships:", error);
        res.status(500).send({ message: "Failed to fetch top scholarships" });
      }
    });

    app.get("/scholarships/:id", async (req, res) => {
      try {
        const { id } = req.params;

        const query = { _id: new ObjectId(id) };
        const scholarship = await scholarshipsCollection.findOne(query);

        if (!scholarship) {
          return res.status(404).send({ message: "Scholarship not found" });
        }

        // Fetch reviews from separate collection
        const externalReviews = await reviewsCollection
          .find({ scholarshipId: id })
          .toArray();

        // Combine both embedded and external reviews
        const allReviews = [
          ...(scholarship.reviews || []),
          ...externalReviews.map((r) => ({
            reviewerImage: r.userImage,
            reviewerName: r.userName,
            reviewDate: r.date,
            ratingPoint: r.rating,
            comments: r.comment,
          })),
        ];

        res.send({ ...scholarship, allReviews }); // include merged reviews
      } catch (error) {
        console.error("Error fetching scholarship by ID:", error);
        res.status(500).send({ message: "Failed to fetch scholarship" });
      }
    });

    // update scholarship

    app.patch("/scholarships/:id", async (req, res) => {
      const { id } = req.params;
      const updatedData = req.body;
      //  console.log(updatedData);

      try {
        const result = await scholarshipsCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: updatedData }
        );

        if (result.modifiedCount === 0) {
          return res
            .status(404)
            .send({ message: "No scholarship was updated" });
        }

        res.send(result);
      } catch (err) {
        console.error("Update failed:", err);
        res.status(500).send({ message: "Failed to update scholarship" });
      }
    });

    // delete scholarship

    app.delete("/scholarships/:id", async (req, res) => {
      const { id } = req.params;
      try {
        const result = await scholarshipsCollection.deleteOne({
          _id: new ObjectId(id),
        });
        res.send(result);
      } catch (err) {
        res.status(500).send({ message: "Failed to delete scholarship" });
      }
    });

    // stripe payment
    app.post("/create-payment-intent", async (req, res) => {
      const { amount } = req.body;
      const paymentIntent = await stripe.paymentIntents.create({
        amount: amount * 100, // Convert to cents
        currency: "usd",
        payment_method_types: ["card"],
      });
      res.send({ clientSecret: paymentIntent.client_secret });
    });

    // store it to the db

    app.post("/applied-scholarships", async (req, res) => {
      try {
        const application = req.body;

        if (!application?.userEmail || !application?.scholarshipId) {
          return res.status(400).send({ message: "Missing required fields" });
        }

        // Fetch scholarship to attach additional details
        const scholarship = await scholarshipsCollection.findOne({
          _id: new ObjectId(application.scholarshipId),
        });

        application.universityId = scholarship?.universityId || "unknown";
        application.universityName = scholarship?.universityName || "unknown";
        application.scholarshipName = scholarship?.scholarshipName || "unknown";

        if (!application.status) {
          application.status = "pending";
        }

        // ✅ Add payment tracking
        application.paymentStatus = "paid";
        application.amountPaid = scholarship?.applicationFees || 0;
        application.serviceCharge = scholarship?.serviceCharge || 0;

        const result = await appliedCollection.insertOne(application);
        res.send(result);
      } catch (err) {
        console.error("Error saving application:", err);
        res.status(500).send({ message: "Failed to save application" });
      }
    });

    // get application for applied scholarship

    app.get("/applied-scholarships", async (req, res) => {
      const userEmail = req.query.email;
      if (!userEmail) {
        return res.status(400).send({ message: "Email query required" });
      }

      const applications = await appliedCollection
        .find({ userEmail })
        .toArray();
      res.send(applications);
    });
    // get all applications for moderator
    app.get("/applied-scholarships/all", async (req, res) => {
      try {
        const { sortBy, order } = req.query;

        const sortOrder = order === "desc" ? -1 : 1;

        let pipeline = [];

        if (sortBy === "appliedAt") {
          pipeline.push({
            $addFields: {
              appliedAtDate: { $toDate: "$appliedAt" },
            },
          });
          pipeline.push({
            $sort: { appliedAtDate: sortOrder },
          });
        } else {
          // Default: sort by appliedAt descending
          pipeline.push({
            $addFields: {
              appliedAtDate: { $toDate: "$appliedAt" },
            },
          });
          pipeline.push({
            $sort: { appliedAtDate: -1 },
          });
        }

        const applications = await appliedCollection
          .aggregate(pipeline)
          .toArray();

        res.send(applications);
      } catch (err) {
        console.error("Failed to fetch sorted applications:", err);
        res.status(500).send({ error: "Failed to fetch applications" });
      }
    });

    app.get("/user-applications/:email", async (req, res) => {
      const userEmail = req.params.email;
      if (!userEmail)
        return res.status(400).send({ message: "Email required" });

      // Fetch all user applications
      const applications = await appliedCollection
        .find({ userEmail })
        .toArray();

      // For each application, fetch related scholarship fees and service charge
      const applicationsWithFees = await Promise.all(
        applications.map(async (app) => {
          const scholarship = await scholarshipsCollection.findOne({
            _id: new ObjectId(app.scholarshipId),
          });
          return {
            ...app,
            applicationFees: scholarship?.applicationFees || 0,
            serviceCharge: scholarship?.serviceCharge || 0,
            universityAddress:
              scholarship?.location?.address || "Not Available",
            subjectCategory:
              scholarship?.scholarshipCategory || "Not Available",
          };
        })
      );

      res.send(applicationsWithFees);
    });

    // put applied scholarship update only if pending

    app.put("/applied-scholarships/:id", async (req, res) => {
      const { id } = req.params;
      const updateData = req.body;

      const filter = { _id: new ObjectId(id), status: "pending" };
      const update = { $set: updateData };

      const result = await appliedCollection.updateOne(filter, update);
      res.send(result);
    });

    // cancel application

    app.delete("/applied-scholarships/:id", async (req, res) => {
      const { id } = req.params;
      const result = await appliedCollection.deleteOne({
        _id: new ObjectId(id),
      });
      res.send(result);
    });

    // post reviews

    app.post("/reviews", async (req, res) => {
      const review = req.body;
      if (
        !review.rating ||
        !review.comment ||
        !review.date ||
        !review.scholarshipId ||
        !review.scholarshipName ||
        !review.universityName ||
        !review.universityId ||
        !review.userName ||
        !review.userEmail
      ) {
        return res
          .status(400)
          .send({ message: "Missing required review fields" });
      }
      try {
        const result = await reviewsCollection.insertOne(review);
        res.send(result);
      } catch (error) {
        console.error("Error posting review:", error);
        res.status(500).send({ message: "Failed to post review" });
      }
    });

    // GET all reviews
    app.get("/reviews", async (req, res) => {
      try {
        const reviews = await reviewsCollection.find().toArray(); // ✅ correct
        console.log("Fetched reviews:", reviews);
        res.send(reviews);
      } catch (error) {
        console.error("❌ Error fetching reviews:", error);
        res.status(500).send({ error: "Failed to fetch reviews" });
      }
    });

    app.get("/all-reviews", async (req, res) => {
      try {
        const reviewsFromCollection = await reviewsCollection.find().toArray();
        const scholarships = await scholarshipsCollection.find().toArray();

        const embeddedReviews = scholarships.flatMap((sch) => {
          return (sch.reviews || []).map((r, index) => ({
            reviewerImage: r.reviewerImage || "/default.png",
            reviewerName: r.reviewerName || "Anonymous",
            reviewDate: r.reviewDate || "Unknown",
            ratingPoint: r.ratingPoint || 0,
            comments: r.comments || "No comment",
            scholarshipName: sch.scholarshipName,
            universityName: sch.universityName,
            scholarshipCategory: sch.scholarshipCategory || "Unknown",
            from: "embedded",
            _id: `${sch._id}_${index}`,
          }));
        });

        const reviewsFromCollectionMapped = reviewsFromCollection.map((r) => ({
          reviewerImage: r.userImage,
          reviewerName: r.userName,
          reviewDate: r.date,
          ratingPoint: r.rating,
          comments: r.comment,
          scholarshipName: r.scholarshipName,
          universityName: r.universityName,
          scholarshipCategory: "N/A",
          from: "collection",
          _id: r._id,
        }));

        const allReviews = [...embeddedReviews, ...reviewsFromCollectionMapped];

        res.send(allReviews);
      } catch (err) {
        console.error("Error loading all reviews:", err);
        res.status(500).send({ error: "Failed to load all reviews" });
      }
    });

    // DELETE embedded review from scholarships.reviews array
    app.delete("/embedded-reviews/:scholarshipId", async (req, res) => {
      const { scholarshipId } = req.params;
      const { reviewerName, reviewDate } = req.body;

      if (!reviewerName || !reviewDate) {
        return res.status(400).send({ message: "Missing required fields" });
      }

      try {
        const result = await scholarshipsCollection.updateOne(
          { _id: new ObjectId(scholarshipId) },
          {
            $pull: {
              reviews: {
                reviewerName: reviewerName,
                reviewDate: reviewDate,
              },
            },
          }
        );

        if (result.modifiedCount === 0) {
          return res
            .status(404)
            .send({ message: "Review not found or already deleted" });
        }

        res.send({ message: "Embedded review deleted successfully" });
      } catch (err) {
        console.error("Error deleting embedded review:", err);
        res.status(500).send({ message: "Failed to delete embedded review" });
      }
    });

    // edit reviews

    app.patch("/reviews/:id", async (req, res) => {
      const { id } = req.params;
      const updated = req.body;

      const result = await reviewsCollection.updateOne(
        { _id: new ObjectId(id) },
        { $set: updated }
      );
      res.send(result);
    });

    // delete reviews

    app.delete("/reviews/:id", async (req, res) => {
      const { id } = req.params;
      const result = await reviewsCollection.deleteOne({
        _id: new ObjectId(id),
      });
      res.send(result);
    });

    app.post("/users", async (req, res) => {
      const { email, name, role } = req.body;

      if (!email || !name) {
        return res.status(400).send({ message: "Missing name or email" });
      }

      try {
        const existing = await usersCollection.findOne({ email });
        if (existing) {
          return res.status(200).send(existing); // Already exists
        }

        const result = await usersCollection.insertOne({
          email,
          name,
          role: role || "user",
          createdAt: new Date(),
          lastLogin: new Date(),
        });

        res
          .status(201)
          .send({ message: "User saved", insertedId: result.insertedId });
      } catch (err) {
        console.error("Error saving user:", err);
        res.status(500).send({ message: "Failed to save user" });
      }
    });

    app.get("/users/:email", async (req, res) => {
      const email = req.params.email;
      try {
        const user = await usersCollection.findOne({ email });
        res.send(user || null);
      } catch (err) {
        res.status(500).send({ message: "Failed to get user" });
      }
    });

    // check users roles

    app.get("/users/role/:email", async (req, res) => {
      const email = req.params.email;
      if (!email) return res.status(400).send({ message: "Email required" });

      try {
        const user = await usersCollection.findOne({ email });
        res.send({ role: user?.role || "user" });
      } catch (err) {
        console.error("Error fetching role:", err);
        res.status(500).send({ message: "Failed to fetch role" });
      }
    });

    // get all useres, modertor
    app.get("/users", async (req, res) => {
      try {
        const users = await usersCollection.find().toArray();
        res.send(users);
      } catch (err) {
        res.status(500).send({ message: "Failed to fetch users" });
      }
    });

    // update user role

    app.patch("/users/role/:id", async (req, res) => {
      const { id } = req.params;
      const { role } = req.body;

      try {
        const result = await usersCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: { role } }
        );
        res.send(result);
      } catch (err) {
        res.status(500).send({ message: "Failed to update role" });
      }
    });

    // delete user by ID
    app.delete("/users/:id", async (req, res) => {
      const { id } = req.params;

      if (!ObjectId.isValid(id)) {
        return res.status(400).send({ message: "Invalid ID format" });
      }

      try {
        const result = await usersCollection.deleteOne({
          _id: new ObjectId(id),
        });

        if (result.deletedCount === 0) {
          return res.status(404).send({ message: "User not found" });
        }

        res.send({
          message: "User deleted successfully",
          deletedCount: result.deletedCount,
        });
      } catch (err) {
        console.error("Error deleting user:", err);
        res.status(500).send({ message: "Failed to delete user" });
      }
    });
    app.get("/analytics/overview", async (req, res) => {
      try {
        const totalUsers = await usersCollection.countDocuments();
        const userRoles = await usersCollection
          .aggregate([{ $group: { _id: "$role", count: { $sum: 1 } } }])
          .toArray();

        const appPerScholarship = await appliedCollection
          .aggregate([
            { $group: { _id: "$scholarshipName", count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 5 },
          ])
          .toArray();

        const reviewsPerScholarship = await reviewsCollection
          .aggregate([
            { $group: { _id: "$scholarshipName", count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 5 },
          ])
          .toArray();

        res.send({
          totalUsers,
          userRoles,
          appPerScholarship,
          reviewsPerScholarship,
        });
      } catch (err) {
        console.error("Error loading analytics:", err);
        res.status(500).send({ message: "Failed to load analytics" });
      }
    });

    // Test MongoDB connection
    // await client.db("admin").command({ ping: 1 });
    console.log(" Connected to MongoDB!");
  } catch (error) {
    console.error(" MongoDB connection failed:", error);
  }
}

run().catch(console.dir);

// Sample route
app.get("/", (req, res) => {
  res.send("UniScholar backend is running");
});

// Start server
app.listen(port, () => {
  console.log(` Server listening on port ${port}`);
});
