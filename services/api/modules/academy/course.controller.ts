import type { Request, Response } from "express";
import {
	availableCourses,
	purchasedCourses,
	purchasedCourseById,
	purchaseCourseById,
} from "./course.repository.js";
import { HTTP_STATUS } from "../../constants/constants.js";
import { validatePurchaseCourse } from "./course.validator.js";

// LEGACY: the course endpoints read `req.user.id`, which the auth middleware
// never sets (it sets userId/authId), so this has always been undefined and
// course purchases are saved with no user. Kept as-is on purpose: the purchase
// endpoint takes a dummy payment (no Razorpay), so "fixing" the id would hand
// out free courses. Remove or rebuild this module with real payments.
const legacyCourseUserId = (req: Request<Record<string, string>>): string | undefined =>
	(req.user as unknown as { id?: string }).id;

const getAvailableCourses = async (req: Request<Record<string, string>>, res: Response) => {
	const courses = await availableCourses();
	return res.status(HTTP_STATUS.OK).json({
		status: HTTP_STATUS.OK,
		message: "Available courses retrieved successfully",
		data: courses,
	});
};

const getPurchasedCourses = async (req: Request<Record<string, string>>, res: Response) => {
	const courses = await purchasedCourses(legacyCourseUserId(req));
	console.log(req.user);
	return res.status(HTTP_STATUS.OK).json({
		status: HTTP_STATUS.OK,
		message: "Purchased courses retrieved successfully",
		data: courses,
	});
};

const getCourseById = async (req: Request<Record<string, string>>, res: Response) => {
	const course = await purchasedCourseById(legacyCourseUserId(req), req.params.courseId);
	return res.status(HTTP_STATUS.OK).json({
		status: HTTP_STATUS.OK,
		message: "Course retrieved successfully",
		data: course,
	});
};

const purchaseCourse = async (req: Request<Record<string, string>>, res: Response) => {
	const { courseId } = req.params;
	const validation = validatePurchaseCourse({ courseId, ...req.body });
	if (validation.errors) {
		return res.status(HTTP_STATUS.BAD_REQUEST).json({
			errors: validation.errors,
			message: validation.message,
		});
	}

	const { transactionId, pricePaid, paymentMethod } = validation.data;
	const purchasedAt = new Date();
	const course = await purchaseCourseById(
		legacyCourseUserId(req),
		courseId,
		transactionId,
		pricePaid,
		paymentMethod,
		purchasedAt
	);
	return res.status(HTTP_STATUS.OK).json({
		status: HTTP_STATUS.OK,
		message: "Course purchased successfully",
		data: course,
	});
};

export {
	getAvailableCourses,
	getPurchasedCourses,
	getCourseById,
	purchaseCourse,
};
