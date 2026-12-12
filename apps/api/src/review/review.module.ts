import { Module } from "@nestjs/common";
import { FuelModule } from "../fuel/fuel.module.js";
import { ReviewController } from "./review.controller.js";

@Module({
  imports: [FuelModule],
  controllers: [ReviewController],
})
export class ReviewModule {}
